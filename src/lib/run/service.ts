import type { Repo } from '@/lib/db/repo';
import { messageBlocks } from './blocks';
import { CellNotFoundError, resolveBlock } from './cellRef';
import { UvMissingError, type createEnvManager, type ResolvedEnv } from './env';
import { installFix, type RunMachine, type UvCheck } from './machine';
import { Job, Stopped } from './job';
import { PRELUDE, packageFor } from './packages';
import { createCaps, createChannel, toOutput } from './relay';
import { RunnerSession, type createSessionPool } from './session';
import type { CellRef, CellStatus, CodeCell, Install, RunEvent, RunOutput } from './types';

export { CellNotFoundError };

type Pool = ReturnType<typeof createSessionPool>;
type EnvManager = Pick<ReturnType<typeof createEnvManager>, 'ensure' | 'install'>;
type Ev = Record<string, unknown>;
type InstallResult = { pkg: string; ok: boolean; version: string | null; message?: string };

/** One lesson's queue: one job at a time. */
interface Lane { tail: Promise<void>; jobs: number; waiting: Set<{ cancel(): void }>; active: Job | null }
/** After the grace period's kill, how long to wait for the exit before ending the job anyway. */
const KILL_MARGIN_MS = 1000;

/** The runner process ended while a request was in flight. */
class SessionEnded extends Error {
  constructor(readonly code: unknown, readonly stderr: string) {
    super(`The Python session ended (exit ${code}). Press Run to start a new one.`);
  }
}
const endedText = (e: SessionEnded) => `${e.message}\n${e.stderr ? `${e.stderr.trimEnd()}\n` : ''}`;
const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const PRELUDE_PKGS = new Set(PRELUDE.map((p) => p.pkg));

/** uv missing: a short message; the install line goes in `fix`. Other check failures carry their own text. */
function uvFailed(m: RunMachine, fix: string | null): RunEvent {
  const line = installFix(m);
  if (fix && fix !== line) return { type: 'failed', message: fix };
  return { type: 'failed', message: `uv is not installed on ${m.kind === 'ssh' ? 'the server' : 'this computer'}`, fix: line };
}

/** Setting `run_timeout_min` in ms: default 10 minutes; non-positive or non-numeric values are ignored. */
export function runTimeoutMs(setting: string | null): number {
  const n = Number(setting);
  return (setting != null && setting.trim() !== '' && Number.isFinite(n) && n > 0 ? n : 10) * 60_000;
}

export function createRunService(deps: {
  repo: Repo; env: EnvManager; pool: Pool;
  machine: () => RunMachine; checkUv: (m: RunMachine) => Promise<UvCheck>; timeoutMs: () => number;
  /** How long stop and the timeout wait for the interrupt to land before the session is closed (5 s). */
  graceMs?: number;
}) {
  const { repo, pool } = deps;
  const graceMs = deps.graceMs ?? 5000;
  const lanes = new Map<string, Lane>();
  /** What the pool's start (startSession) spawns for a lesson: set right before pool.get. */
  const targets = new Map<string, { m: RunMachine; env: ResolvedEnv }>();
  /** machine + env dir + cwd the lesson's live session started with. */
  const tags = new Map<string, string>();
  const preluded = new WeakSet<RunnerSession>();
  /** Sessions startSession is bringing up (not ready yet), so Stop can kill one that never gets there. */
  const starting = new Map<string, RunnerSession>();

  /** Waits for the lesson's queue. Returns the lane and a release function, or null when stop dropped it. */
  async function acquire(lessonId: string, onQueued?: () => void): Promise<{ lane: Lane; release: () => void } | null> {
    let lane = lanes.get(lessonId);
    if (!lane) lanes.set(lessonId, (lane = { tail: Promise.resolve(), jobs: 0, waiting: new Set(), active: null }));
    const l = lane;
    const ahead = l.jobs > 0;
    l.jobs++;
    let open!: () => void;
    const mine = new Promise<void>((r) => { open = r; });
    const prev = l.tail;
    l.tail = prev.then(() => mine); // the next job waits for the previous one too, even if this one is dropped
    const release = () => {
      open();
      if (--l.jobs === 0 && lanes.get(lessonId) === l) lanes.delete(lessonId);
    };
    if (!ahead) return { lane: l, release };
    onQueued?.();
    let cancel!: () => void;
    const dropped = new Promise<'drop'>((r) => { cancel = () => r('drop'); });
    const w = { cancel };
    l.waiting.add(w);
    const r = await Promise.race([prev.then(() => 'go' as const), dropped]);
    l.waiting.delete(w);
    if (r === 'drop') { release(); return null; }
    return { lane: l, release };
  }

  /** Stop or timeout: abort installs, interrupt an exec; past the grace period close the lesson's session (and
   *  one still starting), and a second later stop waiting for anything, so the job always ends. */
  function interrupt(lessonId: string, job: Job, reason: 'interrupted' | 'timeout') {
    if (job.reason) return;
    job.reason = reason;
    job.pause();
    job.ac.abort();
    job.session?.interrupt();
    job.later(graceMs, () => {
      pool.close(lessonId);
      job.session?.kill();
      starting.get(lessonId)?.kill();
      job.later(KILL_MARGIN_MS, () => job.giveUp());
    });
  }

  function newJob(lessonId: string): Job {
    const ms = deps.timeoutMs();
    const job: Job = new Job(Number.isFinite(ms) && ms > 0 ? ms : 600_000, () => interrupt(lessonId, job, 'timeout'));
    job.resume();
    return job;
  }

  /** One request through its terminal event. Throws SessionEnded on exit, Stopped when the job is ending. */
  async function call(job: Job, s: RunnerSession, op: Ev): Promise<Ev> {
    job.check();
    const r = await job.guard((async () => {
      let last: Ev = {};
      for await (const ev of s.request(op)) last = ev;
      return last;
    })());
    if (r.ev === 'exit') throw new SessionEnded(r.code, String(r.stderr ?? ''));
    job.check();
    return r;
  }
  /** Top-level modules `code` imports that are not importable; null on a syntax error. */
  async function missing(job: Job, s: RunnerSession, code: string): Promise<string[] | null> {
    const r = await call(job, s, { op: 'missing', code });
    return r.ev === 'missing' && Array.isArray(r.modules) ? r.modules.map(String) : null;
  }

  /** env.ensure, then the lesson's session (closing one from another machine or env), prelude on a fresh one. */
  async function openSession(lessonId: string, m: RunMachine, job: Job): Promise<RunnerSession> {
    // Setting up the environment (a first `uv venv` may download Python) is not the student's code: no clock.
    job.pause();
    let env: ResolvedEnv;
    try {
      env = await job.guard(deps.env.ensure(lessonId, job.ac.signal));
    } finally {
      job.resume();
    }
    job.check();
    const tag = JSON.stringify([m.key, env.dir, env.cwd]);
    if (tags.get(lessonId) !== tag && pool.peek(lessonId)) pool.close(lessonId);
    targets.set(lessonId, { m, env });
    let s: RunnerSession;
    try {
      s = await job.guard(pool.get(lessonId));
    } catch (e) {
      if (job.reason || e instanceof Stopped) throw new Stopped();
      throw new Error(`Couldn't start Python: ${errMessage(e)}`);
    }
    job.check();
    tags.set(lessonId, tag);
    if (!preluded.has(s)) { await call(job, s, { op: 'prelude' }); preluded.add(s); }
    return s;
  }

  /** Installs; the time budget does not run meanwhile (installs have their own 30-minute cap). */
  async function install(lessonId: string, pkgs: string[], reason: Install['reason'], job: Job): Promise<InstallResult[]> {
    job.pause();
    try {
      return await job.guard(deps.env.install(lessonId, pkgs.map((pkg) => ({ pkg, reason })), job.ac.signal));
    } catch (e) {
      if (e instanceof Stopped) throw e;
      return pkgs.map((pkg) => ({ pkg, ok: false, version: null, message: errMessage(e) }));
    } finally {
      job.resume();
    }
  }

  /** invalidate after installs, and the prelude again when torch or numpy just arrived. */
  async function afterInstall(job: Job, s: RunnerSession, ok: string[], forcePrelude = false) {
    if (!ok.length) return;
    await call(job, s, { op: 'invalidate' });
    if (forcePrelude || ok.some((p) => PRELUDE_PKGS.has(p))) await call(job, s, { op: 'prelude' });
  }

  type Attempt = { status: CellStatus; output: RunOutput[]; error: Extract<RunOutput, { type: 'error' }> | null; durationMs: number };

  async function execOnce(lessonId: string, s: RunnerSession, code: string, job: Job, push: (e: RunEvent) => void): Promise<Attempt> {
    job.check();
    const caps = createCaps();
    const output: RunOutput[] = [];
    let error: Attempt['error'] = null;
    let status: CellStatus = 'error';
    let ended: SessionEnded | null = null;
    let over = false; // set once this attempt is settled: late events are dropped
    const t0 = Date.now();
    job.session = s;
    const loop = (async () => {
      for await (const ev of s.request({ op: 'exec', code })) {
        if (over) return;
        if (ev.ev === 'done') { status = ev.status === 'ok' ? 'ok' : ev.status === 'interrupted' ? 'interrupted' : 'error'; return; }
        if (ev.ev === 'exit') { ended = new SessionEnded(ev.code, String(ev.stderr ?? '')); return; }
        const o = toOutput(ev);
        if (!o) continue;
        if (o.type === 'error') error = o;
        for (const x of caps.add(o)) { output.push(x); push(x); }
      }
    })();
    try {
      await job.guard(loop);
    } catch (e) {
      if (!(e instanceof Stopped)) throw e; // gave up waiting for the killed session: the stop reason is the status
    } finally {
      over = true;
      job.session = null;
    }
    const gone = ended as SessionEnded | null;
    if (job.reason) status = job.reason; // stopped or timed out: that is the status, however the runner ended
    else if (gone) {
      status = 'error';
      const o: RunOutput = { type: 'stderr', text: endedText(gone) };
      output.push(o);
      push(o);
      pool.close(lessonId); // drop the dead session; the next run starts a new one
    }
    return { status, output, error, durationMs: Date.now() - t0 };
  }

  /** The package to install after a run-time error, if the error is a missing module or prelude name. */
  async function retryTarget(job: Job, s: RunnerSession, err: NonNullable<Attempt['error']>): Promise<{ pkg: string; reason: Install['reason'] } | null> {
    if (err.ename === 'ModuleNotFoundError') {
      const mod = /No module named '([^']+)'/.exec(err.evalue)?.[1]?.split('.')[0];
      const pkg = mod ? packageFor(mod) : null;
      if (!mod || !pkg) return null;
      return (await missing(job, s, `import ${mod}`))?.includes(mod) ? { pkg, reason: 'error' } : null;
    }
    if (err.ename === 'NameError') {
      const name = /name '([^']+)' is not defined/.exec(err.evalue)?.[1];
      const p = PRELUDE.find((x) => x.alias === name);
      if (!p) return null;
      return (await missing(job, s, `import ${p.pkg}`))?.includes(p.pkg) ? { pkg: p.pkg, reason: 'prelude' } : null;
    }
    return null;
  }

  async function runJob(lessonId: string, ref: CellRef, originalHash: string, code: string, push: (e: RunEvent) => void) {
    const slot = await acquire(lessonId, () => push({ type: 'queued' }));
    if (!slot) { push({ type: 'done', status: 'interrupted', durationMs: 0, installs: [] }); return; }
    // Set up inside the try: whatever throws, the finally releases the lane.
    let job: Job | null = null;
    let m: RunMachine | null = null;
    const installs: Install[] = [];
    let started = false;
    let finished = false;
    let last: Attempt | null = null;
    const finish = (status: CellStatus, output: RunOutput[], durationMs: number) => {
      if (finished) return;
      finished = true;
      if (started) repo.finishCell(ref.messageId, ref.index, { status, output, durationMs, installs });
      push({ type: 'done', status, durationMs, installs });
    };
    const record = (r: InstallResult, reason: Install['reason']) => {
      installs.push({ pkg: r.pkg, version: r.version, at: Date.now(), reason });
      push({ type: 'installed', pkg: r.pkg, version: r.version });
    };
    try {
      job = slot.lane.active = newJob(lessonId);
      m = deps.machine();
      const env = repo.getEnv(lessonId);
      if (!env || env.machine !== m.key) {
        const uv = await job.guard(deps.checkUv(m));
        job.check();
        if (!uv.ok) { push(uvFailed(m, uv.fix)); return; }
      }
      const s = await openSession(lessonId, m, job);

      // Imports the block needs that are not installed: install them first. Failures stay quiet (ruling 4).
      const staticFailed = new Map<string, string>();
      const pkgs = [...new Set((await missing(job, s, code) ?? []).map(packageFor).filter((p): p is string => !!p))];
      if (pkgs.length) {
        push({ type: 'preparing', pkgs });
        const ok: string[] = [];
        for (const r of await install(lessonId, pkgs, 'import', job)) {
          if (r.ok) { record(r, 'import'); ok.push(r.pkg); } else staticFailed.set(r.pkg, r.message ?? 'Not installed');
        }
        await afterInstall(job, s, ok);
      }
      job.check();

      repo.startCell(lessonId, { kind: ref.kind, messageId: ref.messageId, index: ref.index }, originalHash, code);
      started = true;
      let a = (last = await execOnce(lessonId, s, code, job, push));

      // A missing module (or prelude name) at run time: install it and run the block once more.
      if (a.status === 'error' && a.error && !job.reason && s.alive) {
        const t = await retryTarget(job, s, a.error);
        if (t && staticFailed.has(t.pkg)) push({ type: 'install_failed', pkg: t.pkg, message: staticFailed.get(t.pkg)! });
        else if (t) {
          push({ type: 'preparing', pkgs: [t.pkg], afterError: true });
          const [r] = await install(lessonId, [t.pkg], t.reason, job);
          job.check();
          if (r.ok) {
            record(r, t.reason);
            await afterInstall(job, s, [r.pkg], t.reason === 'prelude');
            push({ type: 'retry' });
            a = last = await execOnce(lessonId, s, code, job, push);
          } else push({ type: 'install_failed', pkg: r.pkg, message: r.message ?? 'Not installed' });
        }
      }
      finish(a.status, a.output, a.durationMs);
    } catch (e) {
      if (e instanceof SessionEnded) pool.close(lessonId);
      const keep = last?.output ?? [];
      const ms = last?.durationMs ?? 0;
      if (job?.reason) return finish(job.reason, keep, ms);
      if (started) {
        const o: RunOutput = { type: 'stderr', text: e instanceof SessionEnded ? endedText(e) : `${errMessage(e)}\n` };
        push(o);
        return finish('error', [...keep, o], ms);
      }
      push(e instanceof UvMissingError && m ? uvFailed(m, e.fix) : { type: 'failed', message: e instanceof SessionEnded ? e.message : errMessage(e) });
    } finally {
      job?.end();
      slot.lane.active = null;
      slot.release();
    }
  }

  async function preinstallJob(lessonId: string, m: RunMachine, blocks: string[]) {
    const slot = await acquire(lessonId);
    if (!slot) return;
    let job: Job | null = null;
    try {
      job = slot.lane.active = newJob(lessonId);
      const s = await openSession(lessonId, m, job);
      // Blocks are often fragments of one program; if the joined code does not parse, ask block by block.
      let mods = await missing(job, s, blocks.join('\n\n'));
      if (mods == null) {
        const all = new Set<string>();
        for (const b of blocks) for (const x of (await missing(job, s, b)) ?? []) all.add(x);
        mods = [...all];
      }
      const pkgs = [...new Set(mods.map(packageFor).filter((p): p is string => !!p))];
      if (!pkgs.length) return;
      const res = await install(lessonId, pkgs, 'import', job);
      await afterInstall(job, s, res.filter((r) => r.ok).map((r) => r.pkg));
    } catch (e) {
      if (e instanceof SessionEnded) pool.close(lessonId);
      if (!job?.reason) console.error('[run] preinstall failed', e);
    } finally {
      job?.end();
      slot.lane.active = null;
      slot.release();
    }
  }

  function stop(lessonId: string) {
    const lane = lanes.get(lessonId);
    if (!lane) return;
    for (const w of [...lane.waiting]) w.cancel();
    if (lane.active) interrupt(lessonId, lane.active, 'interrupted');
  }

  return {
    /**
     * Validates the ref (a Python block `index` of a teacher message of this lesson, or of a side answer of one of
     * its questions; else CellNotFoundError, thrown at once) and streams RunEvents. `code` is what the editor holds.
     * Aborting `signal` (the HTTP request) does not stop the run: it goes on and is stored; Stop ends it.
     * The timeout (`timeoutMs`) covers the job from leaving the queue (session start, prelude, exec), not env.ensure or installs.
     */
    run(lessonId: string, ref: CellRef, code: string, signal?: AbortSignal): AsyncIterable<RunEvent> {
      const { originalHash } = resolveBlock(repo, lessonId, ref);
      void signal;
      const ch = createChannel<RunEvent>();
      void runJob(lessonId, ref, originalHash, code, ch.push).catch((e) => {
        ch.push({ type: 'failed', message: errMessage(e) });
      }).finally(() => ch.end());
      return ch.iterable;
    },
    /** Interrupts the run (or aborts the install) in progress; drops queued runs. */
    stop,
    /** Closes the lesson's session (stopping a run first); the next run starts fresh. */
    restart(lessonId: string) {
      stop(lessonId);
      pool.close(lessonId);
      starting.get(lessonId)?.kill();
      tags.delete(lessonId);
    },
    /** Ruling 3: only when the lesson has an environment on this machine. Installs what the newest teacher message imports; never execs. */
    preinstall(lessonId: string) {
      try {
        const m = deps.machine();
        const env = repo.getEnv(lessonId);
        if (!env || env.machine !== m.key) return;
        const last = repo.listMessages(lessonId).filter((x) => x.role === 'teacher').at(-1);
        const blocks = last ? messageBlocks(last.content).map((b) => b.code) : [];
        if (!blocks.length) return;
        void preinstallJob(lessonId, m, blocks);
      } catch (e) {
        console.error('[run] preinstall failed', e);
      }
    },
    /** Stores the reader's edit of a block; null (Reset) or the original code clears it. */
    edit(lessonId: string, ref: CellRef, code: string | null): CodeCell {
      const { code: original, originalHash } = resolveBlock(repo, lessonId, ref);
      return repo.saveEdit(lessonId, ref, originalHash, code == null || code === original ? null : code);
    },
    /** True while a run or install is in progress or queued for the lesson. */
    isBusy: (lessonId: string) => (lanes.get(lessonId)?.jobs ?? 0) > 0,
    /** The pool's `start` in server.ts: the runner in the lesson's env, cwd as resolved by the last env.ensure. */
    async startSession(lessonId: string): Promise<RunnerSession> {
      const t = targets.get(lessonId);
      if (!t) throw new Error('No environment for this lesson');
      const s = new RunnerSession(t.m.runner(t.env.dir, t.env.cwd));
      starting.set(lessonId, s);
      try {
        await s.ready();
        return s;
      } catch (e) {
        s.kill();
        throw e;
      } finally {
        if (starting.get(lessonId) === s) starting.delete(lessonId);
      }
    },
  };
}

export type RunService = ReturnType<typeof createRunService>;
