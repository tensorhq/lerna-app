import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import type { createEnvManager, ResolvedEnv } from '@/lib/run/env';
import type { RunMachine, UvCheck } from '@/lib/run/machine';
import { createSessionPool } from '@/lib/run/session';
import { CellNotFoundError, createRunService, runTimeoutMs } from '@/lib/run/service';
import type { CellRef, Install, RunEvent } from '@/lib/run/types';
import { DELETE as resetEnv } from '@/app/api/lessons/[id]/env/route';

const PY = path.resolve(__dirname, '../../src/lib/run/lerna_runner.py');
const hasPython = spawnSync('python3', ['-c', 'print(1)']).status === 0;

let tmp: string;
let site: string;
let repo: Repo;
let lessonId: string;
let machine: RunMachine;
let starts: string[];
let sessions: ChildProcessWithoutNullStreams[];
let hangStart: boolean;
let installs: { pkgs: string[]; reason: Install['reason'] }[];
let uvChecks: string[];
let pools: ReturnType<typeof createSessionPool>[];
let installDelayMs: number;
let ensureDelayMs: number;

const fakeMachine = (key: string): RunMachine => ({
  key, kind: key === 'local' ? 'local' : 'ssh',
  async prepare() {},
  uv: () => { throw new Error('no uv in tests'); },
  // The real runner; -S: no site-packages, so only what the fake install writes is importable.
  runner: () => {
    starts.push(key);
    const args = hangStart ? ['-c', 'import time; time.sleep(60)'] : ['-S', '-u', PY];
    const c = spawn('python3', args, { cwd: tmp, env: { ...process.env, PYTHONPATH: site }, stdio: ['pipe', 'pipe', 'pipe'] });
    sessions.push(c);
    return c;
  },
  show: (p) => ('abs' in p ? p.abs : p.lesson),
  async exists() { return false; },
  async remove() {},
});

// A fake env manager: ensure records the env row; install writes <pkg>.py into the runner's PYTHONPATH.
function fakeEnv() {
  return {
    async ensure(id: string): Promise<ResolvedEnv> {
      const m = machine;
      if (ensureDelayMs) await new Promise((r) => setTimeout(r, ensureDelayMs));
      repo.putEnv(id, { machine: m.key, dir: tmp, cwd: tmp, kind: 'folder', linked: false });
      return { machine: m.key, dir: { abs: tmp }, cwd: { abs: tmp }, kind: 'folder' };
    },
    async install(_id: string, pkgs: { pkg: string; reason: Install['reason'] }[], signal?: AbortSignal) {
      installs.push({ pkgs: pkgs.map((p) => p.pkg), reason: pkgs[0]?.reason });
      if (installDelayMs) {
        await new Promise<void>((r) => {
          const t = setTimeout(r, installDelayMs);
          signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
        });
      }
      return pkgs.map(({ pkg }) => {
        if (signal?.aborted) return { pkg, ok: false, version: null, message: 'Stopped' };
        if (pkg.startsWith('lernakill')) sessions.at(-1)!.kill('SIGKILL'); // the session dies during the install
        if (pkg.startsWith('bad')) return { pkg, ok: false, version: null, message: `no such package ${pkg}` };
        fs.writeFileSync(path.join(site, `${pkg}.py`), 'VALUE = 7\n');
        return { pkg, ok: true, version: '1.0' };
      });
    },
    preparing: () => [],
    info: () => null,
    async reset() {},
  } as unknown as ReturnType<typeof createEnvManager>;
}

function makeService(o: { timeoutMs?: number | (() => number); uv?: UvCheck; graceMs?: number } = {}) {
  // eslint-disable-next-line prefer-const
  let runs: ReturnType<typeof createRunService>;
  const pool = createSessionPool({ max: 3, idleMs: 60_000, start: (id) => runs.startSession(id) });
  pools.push(pool);
  runs = createRunService({
    repo, env: fakeEnv(), pool, machine: () => machine,
    checkUv: async (m) => { uvChecks.push(m.key); return o.uv ?? { ok: true, version: '0.5', fix: null }; },
    timeoutMs: typeof o.timeoutMs === 'function' ? o.timeoutMs : () => (o.timeoutMs as number | undefined) ?? 30_000,
    graceMs: o.graceMs,
  });
  return { runs, pool };
}

async function collect(it: AsyncIterable<RunEvent>) { const out: RunEvent[] = []; for await (const e of it) out.push(e); return out; }
const teacher = (content: string) => repo.addMessage(lessonId, 'teacher', content);
const fence = (...blocks: string[]) => blocks.map((b) => '```python\n' + b + '\n```').join('\n\nSome text.\n\n');
const ref = (messageId: string, index = 0): CellRef => ({ kind: 'lesson', messageId, index });
const done = (evs: RunEvent[]) => evs.find((e) => e.type === 'done') as Extract<RunEvent, { type: 'done' }> | undefined;
const text = (evs: RunEvent[], type: 'stdout' | 'stderr' = 'stdout') =>
  evs.filter((e): e is { type: 'stdout' | 'stderr'; text: string } => e.type === type).map((e) => e.text).join('');
const alive = (c: ChildProcessWithoutNullStreams) => c.exitCode === null && c.signalCode === null;
const waitFor = async (f: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 20)); expect(f()).toBe(true); };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-runsvc-'));
  site = path.join(tmp, 'site');
  fs.mkdirSync(site);
  repo = createRepo(openDb(':memory:'));
  lessonId = repo.createLesson('Python').id;
  machine = fakeMachine('local');
  starts = []; sessions = []; installs = []; uvChecks = []; pools = []; installDelayMs = 0; ensureDelayMs = 0; hangStart = false;
});
afterEach(() => {
  for (const p of pools) p.closeAll();
  for (const c of sessions) c.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!hasPython)('run service', () => {
  it('runs a block and stores the cell', async () => {
    const m = teacher(fence('x = 20\nprint("hi")\nx + 1'));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), 'x = 20\nprint("hi")\nx + 1'));
    expect(text(evs)).toBe('hi\n');
    expect(evs).toContainEqual({ type: 'value', text: '21' });
    expect(done(evs)).toMatchObject({ status: 'ok', installs: [] });
    const cell = repo.getCell(m.id, 0)!;
    expect(cell.status).toBe('ok');
    expect(cell.lastCode).toBe('x = 20\nprint("hi")\nx + 1');
    expect(cell.output).toEqual([{ type: 'stdout', text: 'hi\n' }, { type: 'value', text: '21' }]);
    expect(cell.ranAt).not.toBeNull();
    expect(runs.isBusy(lessonId)).toBe(false);
  });

  it('rejects a ref that is not a python block', () => {
    const m = teacher(fence('print(1)') + '\n\n```js\nconsole.log(1)\n```');
    const u = repo.addMessage(lessonId, 'user', fence('print(2)'));
    const other = repo.createLesson('Other').id;
    const { runs } = makeService();
    expect(() => runs.run(lessonId, ref(m.id, 1), 'x')).toThrow(CellNotFoundError);
    expect(() => runs.run(lessonId, ref(u.id, 0), 'x')).toThrow(CellNotFoundError);
    expect(() => runs.run(other, ref(m.id, 0), 'x')).toThrow(CellNotFoundError);
    expect(() => runs.run(lessonId, { kind: 'side', messageId: m.id, index: 0 }, 'x')).toThrow(CellNotFoundError);
    expect(() => runs.edit(lessonId, ref(m.id, 3), 'x')).toThrow(CellNotFoundError);
  });

  it('runs a block of a side answer', async () => {
    const sq = repo.createSideQuestion(lessonId, { messageId: 'm', exact: 'x', prefix: '', suffix: '' }, 'why?');
    const turn = repo.addSideTurn(sq.id, 'assistant', fence('print("side")'));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, { kind: 'side', messageId: turn.id, index: 0 }, 'print("side")'));
    expect(text(evs)).toBe('side\n');
    expect(repo.getCell(turn.id, 0)).toMatchObject({ kind: 'side', status: 'ok' });
  });

  it('installs a missing import before running and reports it in done.installs', async () => {
    const code = 'import lernademo_a\nprint(lernademo_a.VALUE)';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(evs).toContainEqual({ type: 'preparing', pkgs: ['lernademo_a'] });
    expect(evs).toContainEqual({ type: 'installed', pkg: 'lernademo_a', version: '1.0' });
    expect(text(evs)).toBe('7\n');
    expect(done(evs)!.installs).toEqual([expect.objectContaining({ pkg: 'lernademo_a', version: '1.0', reason: 'import' })]);
    expect(installs).toEqual([{ pkgs: ['lernademo_a'], reason: 'import' }]);
    expect(repo.getCell(m.id, 0)!.installs).toEqual([expect.objectContaining({ pkg: 'lernademo_a' })]);
    expect(evs.some((e) => e.type === 'retry')).toBe(false);
  });

  it('ModuleNotFoundError at run time installs and re-runs once', async () => {
    const code = 'print("attempt")\nm = __import__("lernademo_b")\nprint(m.VALUE)';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    const types = evs.map((e) => e.type);
    expect(types.indexOf('error')).toBeLessThan(types.indexOf('retry'));
    expect(installs).toEqual([{ pkgs: ['lernademo_b'], reason: 'error' }]);
    expect(text(evs.slice(types.indexOf('retry')))).toBe('attempt\n7\n');
    expect(done(evs)).toMatchObject({ status: 'ok', installs: [expect.objectContaining({ pkg: 'lernademo_b', reason: 'error' })] });
    // the first attempt's outputs are not stored
    expect(repo.getCell(m.id, 0)!.output!.some((o) => o.type === 'error')).toBe(false);
    expect(repo.getCell(m.id, 0)!.output!.map((o) => ('text' in o ? o.text : '')).join('')).toBe('attempt\n7\n');
  });

  it('NameError for a prelude alias installs the package, runs the prelude, re-runs once', async () => {
    const code = 'print(np.VALUE)';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(installs).toEqual([{ pkgs: ['numpy'], reason: 'prelude' }]);
    expect(evs.map((e) => e.type)).toContain('retry');
    expect(done(evs)).toMatchObject({ status: 'ok', installs: [expect.objectContaining({ pkg: 'numpy', reason: 'prelude' })] });
    expect(repo.getCell(m.id, 0)!.output).toEqual([{ type: 'stdout', text: '7\n' }]);
  });

  it('a failed static install does not block a block that guards the import', async () => {
    const code = 'try:\n    import badpkg\nexcept ImportError:\n    print("fallback")';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(evs).toContainEqual({ type: 'preparing', pkgs: ['badpkg'] });
    expect(evs.some((e) => e.type === 'install_failed' || e.type === 'installed')).toBe(false);
    expect(text(evs)).toBe('fallback\n');
    expect(done(evs)).toMatchObject({ status: 'ok', installs: [] });
  });

  it('a failed install after ModuleNotFoundError yields install_failed', async () => {
    const code = '__import__("badmod.sub")';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(evs).toContainEqual({ type: 'install_failed', pkg: 'badmod', message: 'no such package badmod' });
    expect(evs.some((e) => e.type === 'retry')).toBe(false);
    expect(done(evs)).toMatchObject({ status: 'error' });
    expect(repo.getCell(m.id, 0)!.output!.some((o) => o.type === 'error')).toBe(true);
  });

  it('a static install failure is reported, not retried, when the run then raises ModuleNotFoundError', async () => {
    const code = 'import badthing';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(evs).toContainEqual({ type: 'install_failed', pkg: 'badthing', message: 'no such package badthing' });
    expect(installs).toHaveLength(1);
    expect(done(evs)).toMatchObject({ status: 'error' });
  });

  it('one block at a time: a second run yields queued and runs after', async () => {
    const a = 'import time\ntime.sleep(0.4)\nprint("a")';
    const b = 'print("b")';
    const m = teacher(fence(a, b));
    const { runs } = makeService();
    const order: string[] = [];
    const track = async (name: string, it: AsyncIterable<RunEvent>) => {
      const evs: RunEvent[] = [];
      for await (const e of it) { evs.push(e); if (e.type === 'done') order.push(name); }
      return evs;
    };
    const pa = track('a', runs.run(lessonId, ref(m.id, 0), a));
    const pb = track('b', runs.run(lessonId, ref(m.id, 1), b));
    expect(runs.isBusy(lessonId)).toBe(true);
    const [ea, eb] = await Promise.all([pa, pb]);
    expect(ea.some((e) => e.type === 'queued')).toBe(false);
    expect(eb[0]).toEqual({ type: 'queued' });
    expect(eb.filter((e) => e.type === 'queued')).toHaveLength(1);
    expect(order).toEqual(['a', 'b']);
    expect(text(eb)).toBe('b\n');
    expect(starts).toHaveLength(1);
  });

  it('stop ends a busy run and the session survives', async () => {
    const busy = 'y = 41\nprint("go", flush=True)\nwhile True:\n    print(1)';
    const after = 'print(y + 1)';
    const m = teacher(fence(busy, after));
    const { runs } = makeService();
    const it = runs.run(lessonId, ref(m.id, 0), busy)[Symbol.asyncIterator]();
    const queued = runs.run(lessonId, ref(m.id, 1), after);
    const evs: RunEvent[] = [];
    for (;;) {
      const r = await it.next();
      if (r.done) break;
      evs.push(r.value);
      if (r.value.type === 'stdout' && r.value.text.includes('go')) { runs.stop(lessonId); break; }
    }
    for (;;) { const r = await it.next(); if (r.done) break; evs.push(r.value); }
    expect(done(evs)).toMatchObject({ status: 'interrupted' });
    const q = await collect(queued);
    expect(q).toEqual([{ type: 'queued' }, { type: 'done', status: 'interrupted', durationMs: 0, installs: [] }]);
    expect(repo.getCell(m.id, 1)).toBeNull();
    const cell = repo.getCell(m.id, 0)!;
    expect(cell.status).toBe('interrupted');
    expect(cell.output!.filter((o) => o.type === 'truncated').length).toBeLessThanOrEqual(1);
    const total = cell.output!.reduce((n, o) => n + (o.type === 'stdout' || o.type === 'stderr' ? o.text.length : 0), 0);
    expect(total).toBeLessThanOrEqual(200_000);
    const again = await collect(runs.run(lessonId, ref(m.id, 1), after));
    expect(text(again)).toBe('42\n');
    expect(starts).toHaveLength(1);
  }, 20_000);

  it('stop closes a session that ignores the interrupt, after the grace period', async () => {
    const code = 'import time\nprint("go", flush=True)\nwhile True:\n    try:\n        time.sleep(10)\n    except KeyboardInterrupt:\n        pass';
    const m = teacher(fence(code));
    const { runs } = makeService({ graceMs: 300 });
    const it = runs.run(lessonId, ref(m.id), code)[Symbol.asyncIterator]();
    const evs: RunEvent[] = [];
    for (;;) {
      const r = await it.next();
      if (r.done) break;
      evs.push(r.value);
      if (r.value.type === 'stdout') { runs.stop(lessonId); break; }
    }
    for (;;) { const r = await it.next(); if (r.done) break; evs.push(r.value); }
    expect(done(evs)).toMatchObject({ status: 'interrupted' });
    expect(text(evs, 'stderr')).not.toContain('The Python session ended');
    expect(repo.getCell(m.id, 0)!.status).toBe('interrupted');
    expect(alive(sessions[0])).toBe(false);
  }, 15_000);

  it('stop aborts an install in progress', async () => {
    installDelayMs = 10_000;
    const code = 'import lernademo_c';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const p = collect(runs.run(lessonId, ref(m.id), code));
    await waitFor(() => installs.length === 1);
    runs.stop(lessonId);
    const evs = await p;
    expect(done(evs)).toMatchObject({ status: 'interrupted' });
    expect(evs.some((e) => e.type === 'stdout' || e.type === 'install_failed')).toBe(false);
  });

  it('timeout interrupts and marks timeout', async () => {
    const code = 'import time; time.sleep(10)';
    const m = teacher(fence(code));
    const { runs } = makeService({ timeoutMs: 1500 });
    const t0 = Date.now();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(done(evs)).toMatchObject({ status: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(repo.getCell(m.id, 0)!.status).toBe('timeout');
  });

  it('the Python session ended: an exit mid-run is an error and is not re-run', async () => {
    const code = 'import os; os._exit(3)';
    const m = teacher(fence(code, 'print("fresh")'));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(done(evs)).toMatchObject({ status: 'error' });
    expect(text(evs, 'stderr')).toContain('The Python session ended (exit 3). Press Run to start a new one.');
    expect(evs.some((e) => e.type === 'retry')).toBe(false);
    expect(repo.getCell(m.id, 0)!.status).toBe('error');
    expect(repo.getCell(m.id, 0)!.output).toEqual([{ type: 'stderr', text: expect.stringContaining('The Python session ended (exit 3)') }]);
    const next = await collect(runs.run(lessonId, ref(m.id, 1), 'print("fresh")'));
    expect(text(next)).toBe('fresh\n');
    expect(starts).toHaveLength(2);
  });

  it('stop during a slow prelude ends interrupted within the grace period', async () => {
    fs.writeFileSync(path.join(site, 'torch.py'), 'import time\ntime.sleep(60)\n');
    const m = teacher(fence('print("never")'));
    const { runs } = makeService({ graceMs: 300 });
    const p = collect(runs.run(lessonId, ref(m.id), 'print("never")'));
    await waitFor(() => sessions.length === 1);
    await new Promise((r) => setTimeout(r, 300)); // the runner is in the prelude, importing torch
    const t0 = Date.now();
    runs.stop(lessonId);
    const evs = await p;
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(evs.at(-1)).toEqual({ type: 'done', status: 'interrupted', durationMs: 0, installs: [] });
    expect(text(evs)).toBe('');
    expect(repo.getCell(m.id, 0)).toBeNull();
    expect(runs.isBusy(lessonId)).toBe(false);
    await waitFor(() => !alive(sessions[0]));
  }, 15_000);

  it('stop during a session start that never becomes ready frees the lane', async () => {
    hangStart = true;
    const m = teacher(fence('print("ok")'));
    const { runs } = makeService({ graceMs: 300 });
    const p = collect(runs.run(lessonId, ref(m.id), 'print("ok")'));
    await waitFor(() => sessions.length === 1);
    runs.stop(lessonId);
    const evs = await p;
    expect(done(evs)).toMatchObject({ status: 'interrupted' });
    expect(runs.isBusy(lessonId)).toBe(false);
    await waitFor(() => !alive(sessions[0]));
    hangStart = false;
    const next = await collect(runs.run(lessonId, ref(m.id), 'print("ok")'));
    expect(text(next)).toBe('ok\n');
  }, 15_000);

  it('the timeout covers a session start that never becomes ready', async () => {
    hangStart = true;
    const m = teacher(fence('print("ok")'));
    const { runs } = makeService({ timeoutMs: 400, graceMs: 200 });
    const evs = await collect(runs.run(lessonId, ref(m.id), 'print("ok")'));
    expect(done(evs)).toMatchObject({ status: 'timeout' });
    expect(runs.isBusy(lessonId)).toBe(false);
  }, 15_000);

  it('install time does not count toward the timeout', async () => {
    installDelayMs = 1500; // longer than the whole budget; start + prelude + exec fit in it with room to spare
    const code = 'import lernademo_t\nprint(lernademo_t.VALUE)';
    const m = teacher(fence(code));
    const { runs } = makeService({ timeoutMs: 1200 });
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(done(evs)).toMatchObject({ status: 'ok' });
    expect(text(evs)).toBe('7\n');
  });

  it('a step after the first attempt that throws keeps that attempt and appends the error', async () => {
    const code = 'print("first")\n__import__("lernakill")';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(evs.some((e) => e.type === 'retry')).toBe(false);
    const d = done(evs)!;
    expect(d.status).toBe('error');
    expect(repo.getCell(m.id, 0)!.durationMs).toBe(d.durationMs);
    const out = repo.getCell(m.id, 0)!.output!;
    expect(out[0]).toEqual({ type: 'stdout', text: 'first\n' });
    expect(out.some((o) => o.type === 'error' && o.ename === 'ModuleNotFoundError')).toBe(true);
    expect(out.at(-1)).toEqual({ type: 'stderr', text: expect.stringContaining('The Python session ended') });
  });

  it('stop finishes the cell once even when the killed session does not exit at once', async () => {
    // Ignores SIGTERM and the interrupt: only the session's SIGKILL (3 s after SIGTERM) ends it.
    const code = 'import signal, time\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\nprint("go", flush=True)\nwhile True:\n    try:\n        time.sleep(10)\n    except KeyboardInterrupt:\n        pass';
    const m = teacher(fence(code));
    const { runs } = makeService({ graceMs: 300 });
    const it = runs.run(lessonId, ref(m.id), code)[Symbol.asyncIterator]();
    const evs: RunEvent[] = [];
    let t0 = 0;
    for (;;) {
      const r = await it.next();
      if (r.done) break;
      evs.push(r.value);
      if (r.value.type === 'stdout') { t0 = Date.now(); runs.stop(lessonId); }
    }
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(evs.filter((e) => e.type === 'done')).toEqual([expect.objectContaining({ status: 'interrupted' })]);
    expect(repo.getCell(m.id, 0)!.status).toBe('interrupted');
    expect(runs.isBusy(lessonId)).toBe(false);
    await waitFor(() => !alive(sessions[0]));
  }, 15_000);

  it('environment setup does not count toward the timeout', async () => {
    ensureDelayMs = 1500;
    const m = teacher(fence('print("ok")'));
    const { runs } = makeService({ timeoutMs: 1200 });
    const evs = await collect(runs.run(lessonId, ref(m.id), 'print("ok")'));
    expect(done(evs)).toMatchObject({ status: 'ok' });
    expect(text(evs)).toBe('ok\n');
  });

  it('a setup step that throws ends the run and frees the lane', async () => {
    let calls = 0;
    const m = teacher(fence('print("ok")'));
    const { runs } = makeService({ timeoutMs: () => { if (calls++ === 0) throw new Error('bad setting'); return 30_000; } });
    const evs = await collect(runs.run(lessonId, ref(m.id), 'print("ok")'));
    expect(evs).toEqual([{ type: 'failed', message: 'bad setting' }]);
    expect(runs.isBusy(lessonId)).toBe(false);
    const next = await collect(runs.run(lessonId, ref(m.id), 'print("ok")'));
    expect(text(next)).toBe('ok\n');
  });

  it('uv missing yields failed with the fix', async () => {
    const m = teacher(fence('print(1)'));
    const fix = 'Install uv on this computer: curl -LsSf https://astral.sh/uv/install.sh | sh';
    const { runs } = makeService({ uv: { ok: false, version: null, fix } });
    const evs = await collect(runs.run(lessonId, ref(m.id), 'print(1)'));
    expect(evs).toEqual([{ type: 'failed', message: 'uv is not installed on this computer', fix }]);
    expect(repo.getCell(m.id, 0)).toBeNull();
    expect(starts).toHaveLength(0);
  });

  it('checks uv only on the first run on a machine', async () => {
    const m = teacher(fence('print(1)'));
    const { runs } = makeService();
    await collect(runs.run(lessonId, ref(m.id), 'print(1)'));
    await collect(runs.run(lessonId, ref(m.id), 'print(1)'));
    expect(uvChecks).toEqual(['local']);
  });

  it("machine change closes the lesson's old session", async () => {
    const m = teacher(fence('z = 5', 'print(z)'));
    const { runs } = makeService();
    await collect(runs.run(lessonId, ref(m.id, 0), 'z = 5'));
    expect(alive(sessions[0])).toBe(true);
    machine = fakeMachine('ssh:box');
    const evs = await collect(runs.run(lessonId, ref(m.id, 1), 'print(z)'));
    await waitFor(() => !alive(sessions[0]));
    expect(starts).toEqual(['local', 'ssh:box']);
    expect(uvChecks).toEqual(['local', 'ssh:box']);
    expect(done(evs)).toMatchObject({ status: 'error' }); // a fresh namespace: z is not defined
  });

  it('restart closes the session; the next run starts fresh', async () => {
    const m = teacher(fence('w = 1', 'print(w)'));
    const { runs } = makeService();
    await collect(runs.run(lessonId, ref(m.id, 0), 'w = 1'));
    runs.restart(lessonId);
    await waitFor(() => !alive(sessions[0]));
    const evs = await collect(runs.run(lessonId, ref(m.id, 1), 'print(w)'));
    expect(done(evs)).toMatchObject({ status: 'error' });
    expect(starts).toHaveLength(2);
  });

  it('Reset environment closes the session: the next run starts a new one with a fresh prelude', async () => {
    fs.writeFileSync(path.join(site, 'numpy.py'), 'VALUE = 7\n'); // the prelude binds np
    const m = teacher(fence('w = 1\ndel np', 'print(w)', 'print(np.VALUE)'));
    const { runs } = makeService();
    let resets = 0;
    const envs = { preparing: () => [], async reset(id: string) { resets++; repo.deleteEnv(id); } };
    const g = globalThis as unknown as { __lerna?: unknown };
    g.__lerna = { repo, runs, envs };
    try {
      expect(done(await collect(runs.run(lessonId, ref(m.id, 0), 'w = 1\ndel np')))).toMatchObject({ status: 'ok' });
      const res = await resetEnv(new Request('http://127.0.0.1/x', { method: 'DELETE' }), { params: Promise.resolve({ id: lessonId }) });
      expect(res.status).toBe(200);
      expect(resets).toBe(1);
      await waitFor(() => !alive(sessions[0]));
      expect(done(await collect(runs.run(lessonId, ref(m.id, 1), 'print(w)')))).toMatchObject({ status: 'error' });
      const evs = await collect(runs.run(lessonId, ref(m.id, 2), 'print(np.VALUE)'));
      expect(text(evs)).toBe('7\n');
      expect(starts).toHaveLength(2);
    } finally {
      delete g.__lerna;
    }
  });

  it('preinstall does nothing without an environment and never execs', async () => {
    const marker = path.join(tmp, 'ran.txt');
    const code = `import lernademo_d\nopen(${JSON.stringify(marker)}, "w").write("x")`;
    teacher(fence(code));
    const { runs } = makeService();
    runs.preinstall(lessonId);
    await new Promise((r) => setTimeout(r, 200));
    await waitFor(() => !runs.isBusy(lessonId));
    expect(installs).toEqual([]);
    expect(starts).toEqual([]);

    repo.putEnv(lessonId, { machine: 'local', dir: tmp, cwd: tmp, kind: 'folder', linked: false });
    runs.preinstall(lessonId);
    expect(runs.isBusy(lessonId)).toBe(true);
    await waitFor(() => !runs.isBusy(lessonId));
    expect(installs).toEqual([{ pkgs: ['lernademo_d'], reason: 'import' }]);
    expect(fs.existsSync(path.join(site, 'lernademo_d.py'))).toBe(true);
    expect(fs.existsSync(marker)).toBe(false);
    expect(repo.listCells(lessonId)).toEqual([]);
  });

  it('preinstall skips an environment on another machine', async () => {
    teacher(fence('import lernademo_e'));
    repo.putEnv(lessonId, { machine: 'ssh:other', dir: tmp, cwd: tmp, kind: 'folder', linked: false });
    const { runs } = makeService();
    runs.preinstall(lessonId);
    await waitFor(() => !runs.isBusy(lessonId));
    expect(installs).toEqual([]);
    expect(starts).toEqual([]);
  });

  it('edit stores and Reset clears', () => {
    const m = teacher(fence('print(1)'));
    const { runs } = makeService();
    const cell = runs.edit(lessonId, ref(m.id), 'print(2)');
    expect(cell.editedCode).toBe('print(2)');
    expect(cell.originalHash).toMatch(/^[0-9a-f]{16}$/);
    expect(runs.edit(lessonId, ref(m.id), 'print(1)').editedCode).toBeNull();
    runs.edit(lessonId, ref(m.id), 'print(3)');
    expect(runs.edit(lessonId, ref(m.id), null).editedCode).toBeNull();
  });

  it('caps relayed and stored text', async () => {
    const code = 'for i in range(30):\n    print("x" * 9999)';
    const m = teacher(fence(code));
    const { runs } = makeService();
    const evs = await collect(runs.run(lessonId, ref(m.id), code));
    expect(text(evs).length).toBeLessThanOrEqual(200_000);
    expect(evs.filter((e) => e.type === 'truncated')).toHaveLength(1);
    const out = repo.getCell(m.id, 0)!.output!;
    expect(out.filter((o) => o.type === 'truncated')).toHaveLength(1);
  });
});

describe('runTimeoutMs', () => {
  it('reads run_timeout_min, default 10, ignoring non-positive and non-numeric values', () => {
    expect(runTimeoutMs(null)).toBe(600_000);
    expect(runTimeoutMs('2')).toBe(120_000);
    expect(runTimeoutMs('0.5')).toBe(30_000);
    for (const bad of ['', '0', '-3', 'abc', 'NaN']) expect(runTimeoutMs(bad)).toBe(600_000);
  });
});
