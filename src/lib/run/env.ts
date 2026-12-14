import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import type { Repo } from '@/lib/db/repo';
import type { Folder } from '@/lib/types';
import { checkUv, installFix, type EnvPath, type RunMachine, type UvCheck } from './machine';
import { validPackageName } from './packages';
import type { EnvInfo, Install } from './types';

export type ResolvedEnv = { machine: string; dir: EnvPath; cwd: EnvPath; kind: 'managed' | 'folder' | 'project'; project?: string };

/** Thrown when uv is not installed where code runs; `fix` is the text to show. */
export class UvMissingError extends Error {
  fix: string;
  constructor(fix: string) {
    super(fix);
    this.name = 'UvMissingError';
    this.fix = fix;
  }
}

/**
 * Where a lesson's environment lives. `folders` are the folders usable on `machineKey` (the caller filters).
 * First editable folder without pyproject.toml: the env is there. With a pyproject.toml: a managed env that links
 * the folder editable, and runs use the folder. No editable folder: the managed lesson dir.
 */
export async function resolveEnv(
  lessonId: string, folders: Folder[], machineKey: string, hasPyproject: (dir: string) => Promise<boolean>,
): Promise<ResolvedEnv> {
  const managed: EnvPath = { lesson: lessonId };
  const first = folders.find((f) => f.writable);
  if (!first) return { machine: machineKey, dir: managed, cwd: managed, kind: 'managed' };
  const where: EnvPath = { abs: first.path };
  if (await hasPyproject(first.path)) return { machine: machineKey, dir: managed, cwd: where, kind: 'project', project: first.path };
  return { machine: machineKey, dir: where, cwd: where, kind: 'folder' };
}

const stored = (p: EnvPath) => ('abs' in p ? p.abs : `lessons/${p.lesson}`);
/** Inverse of how env paths are stored in the database. */
export function toEnvPath(s: string): EnvPath {
  return s.startsWith('/') ? { abs: s } : { lesson: s.replace(/^lessons\//, '') };
}

const pep503 = (n: string) => n.toLowerCase().replace(/[-_.]+/g, '-');
const lastLines = (s: string, n = 3) => s.trim().split('\n').slice(-n).join('\n');
const CAP_MESSAGE = 'Installing took longer than 30 minutes';
const OWNED = ['.venv', 'pyproject.toml', 'uv.lock'];

// Queues are module-level: one env dir is worked on by one uv at a time, however many managers exist.
const envQueues = new Map<string, Promise<unknown>>();
function queued<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const r = (envQueues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = r.catch(() => {});
  envQueues.set(key, tail);
  void tail.then(() => { if (envQueues.get(key) === tail) envQueues.delete(key); });
  return r;
}
// Over SSH one channel serves every short call and every uv; locally this is a no-op.
let sshTail: Promise<unknown> = Promise.resolve();
function inSlot<T>(m: RunMachine, fn: () => Promise<T>): Promise<T> {
  if (m.kind !== 'ssh') return fn();
  const r = sshTail.then(fn, fn);
  sshTail = r.catch(() => {});
  return r;
}

type UvResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean };

export function createEnvManager(deps: { repo: Repo; machine: () => RunMachine; capMs?: number; killGraceMs?: number }) {
  const { repo } = deps;
  const capMs = deps.capMs ?? 30 * 60_000;
  const grace = deps.killGraceMs ?? 3000;
  const pending = new Map<string, string[]>();
  const linkFailed = new Set<string>();
  const keyOf = (m: RunMachine, dir: EnvPath) => `${m.key}\0${stored(dir)}`;

  function runUv(m: RunMachine, dir: EnvPath, args: string[], o: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<UvResult> {
    return inSlot(m, () => new Promise<UvResult>((resolve, reject) => {
      if (o.signal?.aborted) return resolve({ code: null, stdout: '', stderr: '', timedOut: false, aborted: true });
      let child: ChildProcessWithoutNullStreams;
      try { child = m.uv(dir, args); } catch (e) { return reject(e); }
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let aborted = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        if (killTimer) return;
        child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), grace);
      };
      const timer = o.timeoutMs == null ? undefined : setTimeout(() => { timedOut = true; stop(); }, o.timeoutMs);
      const onAbort = () => { aborted = true; stop(); };
      o.signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => { clearTimeout(timer); clearTimeout(killTimer); o.signal?.removeEventListener('abort', onAbort); };
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.stdin.on('error', () => {});
      child.stdin.end();
      child.on('error', (e: NodeJS.ErrnoException) => {
        cleanup();
        if (e.code !== 'ENOENT' || m.kind !== 'local') return reject(e);
        // spawn reports ENOENT for a missing cwd too
        if ('abs' in dir && !fs.existsSync(dir.abs)) return reject(new Error(`Folder not found: ${dir.abs}`));
        reject(new UvMissingError(installFix(m)));
      });
      child.on('close', (code) => {
        cleanup();
        if (code === 127) return reject(new UvMissingError(installFix(m)));
        resolve({ code, stdout, stderr, timedOut, aborted });
      });
    }));
  }

  async function mustUv(m: RunMachine, dir: EnvPath, args: string[], signal?: AbortSignal) {
    const r = await runUv(m, dir, args, { signal, timeoutMs: capMs });
    if (r.aborted) throw new Error('Stopped');
    if (r.timedOut) throw new Error(CAP_MESSAGE);
    if (r.code !== 0) throw new Error(lastLines(r.stderr) || `uv ${args[0]} failed (exit ${r.code})`);
    return r;
  }

  const exists = (m: RunMachine, dir: EnvPath, file: string) => inSlot(m, () => m.exists(dir, file));

  const ensure = (lessonId: string, signal?: AbortSignal) => ensureOn(deps.machine(), lessonId, signal);

  async function ensureOn(m: RunMachine, lessonId: string, signal?: AbortSignal): Promise<ResolvedEnv> {
    await m.prepare();
    // A pyproject.toml that Lerna itself created in a folder must not turn that folder into a "project".
    const hasPyproject = async (dir: string) =>
      repo.createdFiles(lessonId, m.key, dir).includes('pyproject.toml') ? false : exists(m, { abs: dir }, 'pyproject.toml');
    const env = await resolveEnv(lessonId, repo.usableFolders(lessonId), m.key, hasPyproject);
    const dirStr = stored(env.dir);
    const cwdStr = stored(env.cwd);
    return queued(keyOf(m, env.dir), async () => {
      const cur = repo.getEnv(lessonId);
      const same = cur && cur.machine === env.machine && cur.dir === dirStr && cur.cwd === cwdStr && cur.kind === env.kind;
      if (!same) {
        if (cur) repo.deletePackages(lessonId, cur.dir); // package rows are keyed by dir, which can repeat across machines
        repo.putEnv(lessonId, { machine: env.machine, dir: dirStr, cwd: cwdStr, kind: env.kind, linked: false, createdAt: cur?.createdAt });
      }
      // Files created in a user folder go to the ledger, which outlives switching environments.
      const made = (file: string) => { if (env.kind === 'folder' && 'abs' in env.dir) repo.addCreatedFile(lessonId, m.key, `${env.dir.abs.replace(/\/+$/, '')}/${file}`); };
      if (!(await exists(m, env.dir, 'pyproject.toml'))) {
        await mustUv(m, env.dir, ['init', '--bare', '--no-workspace'], signal);
        made('pyproject.toml');
      }
      if (!(await exists(m, env.dir, '.venv'))) {
        await mustUv(m, env.dir, ['venv'], signal);
        made('.venv');
      }
      if (env.kind === 'project' && env.project) await linkProject(m, lessonId, env, signal);
      return env;
    });
  }

  /** Remembered in lesson_env.linked. A failed link is not retried in this process. */
  async function linkProject(m: RunMachine, lessonId: string, env: ResolvedEnv, signal?: AbortSignal) {
    const folder = env.project!;
    const failKey = `${lessonId}\0${folder}`;
    const cur = repo.getEnv(lessonId)!;
    if (linkFailed.has(failKey) || cur.linked) return;
    try {
      await mustUv(m, env.dir, ['add', '--editable', folder], signal);
      repo.putEnv(lessonId, { ...cur, linked: true });
    } catch (e) {
      if (e instanceof UvMissingError || signal?.aborted) throw e;
      linkFailed.add(failKey); // runs still work: cwd is the folder
    }
  }

  async function install(lessonId: string, pkgs: { pkg: string; reason: Install['reason'] }[], signal?: AbortSignal) {
    type Out = { pkg: string; ok: boolean; version: string | null; message?: string };
    const results = new Map<string, Out>();
    const valid: { pkg: string; reason: Install['reason'] }[] = [];
    for (const p of pkgs) {
      if (validPackageName(p.pkg)) valid.push(p);
      else results.set(p.pkg, { pkg: p.pkg, ok: false, version: null, message: `"${p.pkg}" is not a valid package name` });
    }
    const names = valid.map((p) => p.pkg);
    if (names.length) {
      pending.set(lessonId, [...(pending.get(lessonId) ?? []), ...names]);
      try {
        await runInstall(lessonId, valid, results, signal);
      } finally {
        const left = [...(pending.get(lessonId) ?? [])];
        for (const n of names) { const i = left.indexOf(n); if (i >= 0) left.splice(i, 1); }
        if (left.length) pending.set(lessonId, left); else pending.delete(lessonId);
      }
    }
    return pkgs.map((p) => results.get(p.pkg) ?? { pkg: p.pkg, ok: false, version: null, message: 'Not installed' });
  }

  async function runInstall(lessonId: string, valid: { pkg: string; reason: Install['reason'] }[], results: Map<string, { pkg: string; ok: boolean; version: string | null; message?: string }>, signal?: AbortSignal) {
    const m = deps.machine();
    const env = await ensureOn(m, lessonId, signal);
    const dirStr = stored(env.dir);
    await queued(keyOf(m, env.dir), async () => {
      const deadline = Date.now() + capMs;
      const fail = (pkg: string, message: string) => results.set(pkg, { pkg, ok: false, version: null, message });
      const lockBefore = env.kind === 'folder' ? await exists(m, env.dir, 'uv.lock') : true;
      const ok: string[] = [];
      const add = (names: string[]) => runUv(m, env.dir, ['add', ...names], { signal, timeoutMs: Math.max(1, deadline - Date.now()) });
      const stopped = (names: string[], r: UvResult) => {
        const message = r.timedOut ? CAP_MESSAGE : r.aborted ? 'Stopped' : null;
        if (message) for (const n of names) fail(n, message);
        return message != null;
      };
      const all = valid.map((p) => p.pkg);
      const first = await add(all);
      if (first.code === 0) ok.push(...all);
      else if (!stopped(all, first)) {
        if (all.length === 1) fail(all[0], lastLines(first.stderr) || `uv add failed (exit ${first.code})`);
        else {
        const rest = [...all];
        while (rest.length) {
          const n = rest.shift()!;
          const r = await add([n]);
          if (r.code === 0) ok.push(n);
          else if (stopped([n, ...rest], r)) break;
          else fail(n, lastLines(r.stderr) || `uv add failed (exit ${r.code})`);
        }
        }
      }
      if (!ok.length) return;
      if (env.kind === 'folder' && !lockBefore && (await exists(m, env.dir, 'uv.lock'))) {
        if ('abs' in env.dir) repo.addCreatedFile(lessonId, m.key, `${env.dir.abs.replace(/\/+$/, '')}/uv.lock`);
      }
      const versions = new Map<string, string>();
      try {
        const r = await runUv(m, env.dir, ['pip', 'list', '--format', 'json'], { timeoutMs: 60_000 });
        if (r.code === 0) for (const e of JSON.parse(r.stdout) as { name: string; version: string }[]) versions.set(pep503(e.name), e.version);
      } catch (e) {
        if (e instanceof UvMissingError) throw e;
      }
      const at = Date.now();
      for (const p of valid) {
        if (!ok.includes(p.pkg)) continue;
        const version = versions.get(pep503(p.pkg)) ?? null;
        repo.putPackage(lessonId, dirStr, { pkg: p.pkg, version, auto: true, reason: p.reason, addedAt: at });
        results.set(p.pkg, { pkg: p.pkg, ok: true, version });
      }
    });
  }

  return {
    ensure,
    install,
    /** `uv --version` for a run: over SSH it waits its turn in the one-at-a-time slot like every other uv. */
    checkUv: (m: RunMachine): Promise<UvCheck> => inSlot(m, () => checkUv(m)),
    preparing: (lessonId: string) => [...(pending.get(lessonId) ?? [])],
    info(lessonId: string): EnvInfo | null {
      const m = deps.machine();
      const e = repo.getEnv(lessonId);
      if (!e || e.machine !== m.key) return null;
      return {
        dir: m.show(toEnvPath(e.dir)), cwd: m.show(toEnvPath(e.cwd)), kind: e.kind, machine: e.machine,
        packages: repo.listPackages(lessonId, e.dir), preparing: [...(pending.get(lessonId) ?? [])],
      };
    },
    /** .venv and package rows go; managed and project envs are Lerna's own, so their pyproject.toml and uv.lock go too. */
    async reset(lessonId: string): Promise<void> {
      const m = deps.machine();
      const e = repo.getEnv(lessonId);
      if (!e) return;
      if (e.machine === m.key) await m.prepare();
      const dir = toEnvPath(e.dir);
      // A folder env removes only what the ledger says Lerna made there (never the user's own .venv).
      const names = e.kind === 'folder' ? repo.createdFiles(lessonId, m.key, e.dir).filter((f) => OWNED.includes(f)) : OWNED;
      if (e.machine === m.key) await queued(`${e.machine}\0${e.dir}`, () => inSlot(m, () => m.remove(dir, names))); // files on another machine cannot be reached from here
      if (e.kind === 'folder' && e.machine === m.key) repo.forgetCreatedFiles(lessonId, m.key, e.dir);
      repo.deletePackages(lessonId, e.dir);
      repo.deleteEnv(lessonId);
      for (const k of [...linkFailed]) if (k.startsWith(`${lessonId}\0`)) linkFailed.delete(k);
    },
  };
}
