import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findBinary, isExecutable, loginShellLookup } from '@/lib/claude/locate';
import { ensureHelper, sshRun, type RemoteRun } from '@/lib/claude/remote/helper';
import { childEnv } from '@/lib/claude/runner';
import { shellQuote, sshControlDir, sshExecArgs } from '@/lib/claude/transport';
import type { ClaudeConfig } from '@/lib/health';
import { lernaHome } from '@/lib/paths';
import { onShutdown } from '@/lib/shutdown';
import { RUNNER_SCRIPT } from './runnerScript';

/** A place for an environment or a working folder: an absolute path, or the managed folder of a lesson. */
export type EnvPath = { abs: string } | { lesson: string };

/**
 * Where code runs: this computer, or the SSH host Claude runs on. uv children (local uv, or the local ssh client
 * of a remote uv) are tracked and killed at exit; runner children are tracked by RunnerSession.
 */
export interface RunMachine {
  /** `machineOf(...)`: 'local' | 'ssh:<host>'. */
  key: string;
  kind: 'local' | 'ssh';
  /** Await before uv() or runner(): writes the runner file here, or installs the helper on the host (once per process). */
  prepare(): Promise<void>;
  /** uv with cwd = dir (created first when it is a lesson dir). */
  uv(dir: EnvPath, args: string[]): ChildProcessWithoutNullStreams;
  /** The runner: <env>/.venv/bin/python -u lerna_runner.py, cwd = cwd. */
  runner(env: EnvPath, cwd: EnvPath): ChildProcessWithoutNullStreams;
  /** Readable form for UI and DB (`~/.lerna/lessons/<id>` or the absolute path). */
  show(p: EnvPath): string;
  /** Does <dir>/<file> exist. Throws when that cannot be told (SSH failure or timeout). */
  exists(dir: EnvPath, file: string): Promise<boolean>;
  /** Deletes <dir>/<name> recursively; only names Lerna created. */
  remove(dir: EnvPath, names: string[]): Promise<void>;
}

const OWNED = ['.venv', 'pyproject.toml', 'uv.lock'];

// Live uv children of this process (on globalThis: dev HMR may load this module twice). Over SSH the local ssh
// client is enough: when it goes, the helper's watchdog kills the remote uv.
const gu = globalThis as unknown as { __lernaUvChildren?: Set<ChildProcess>; __lernaUvShutdown?: boolean };
const uvChildren = (gu.__lernaUvChildren ??= new Set());
function trackUv<T extends ChildProcess>(child: T): T {
  uvChildren.add(child);
  const forget = () => { uvChildren.delete(child); };
  child.once('close', forget);
  child.once('error', forget);
  return child;
}
/** The shutdown task: SIGKILL every live uv child (at process exit nothing can wait for a graceful stop). */
export function killUvChildren(): void {
  for (const c of uvChildren) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
}
/** Live uv children (tests). */
export const liveUvChildren = (): number => uvChildren.size;
if (!gu.__lernaUvShutdown) { gu.__lernaUvShutdown = true; onShutdown(killUvChildren); }
const UV_KNOWN = (home: string) => [
  path.join(home, '.local/bin/uv'), path.join(home, '.cargo/bin/uv'), '/opt/homebrew/bin/uv', '/usr/local/bin/uv',
];

/** uv's absolute path: `$SHELL -lc 'command -v uv'`, then the known places. Null when nowhere. */
export function locateUv(): string | null {
  const home = os.homedir();
  return findBinary({ setting: null, loginShellLookup: () => loginShellLookup('uv'), exists: isExecutable, home }, UV_KNOWN(home));
}

/** Remembers a found uv path; a miss is not kept, so a uv installed later is found on the next call. */
export function uvResolver(locate: () => string | null): () => string | null {
  let found: string | null = null;
  return () => (found ??= locate());
}
const cachedUv = uvResolver(locateUv);

/** A lesson id is one path segment; anything else could climb out of the lessons folder. */
function lessonId(id: string): string {
  if (!/^[\w-]+$/.test(id)) throw new Error(`not a lesson id: ${id}`);
  return id;
}

function checkFile(file: string) {
  if (!file || file.includes('/') || file === '..' || file === '.') throw new Error(`not a file name: ${file}`);
}

const lastLine = (s: string) => s.trimEnd().split('\n').at(-1);

/** The local machine. `uvBin` (tests) replaces the located uv. */
export function localMachine(home: string = lernaHome(), opts: { uvBin?: string } = {}): RunMachine {
  const dirOf = (p: EnvPath) => ('abs' in p ? p.abs : path.join(home, 'lessons', lessonId(p.lesson)));
  const runnerFile = path.join(home, 'runner', 'lerna_runner.py');
  const env = () => ({ ...childEnv(), MPLBACKEND: 'Agg', PYTHONUNBUFFERED: '1' });

  /** Writes the runner when missing or when its last line differs (another version); tmp file + rename. */
  function writeRunner() {
    try {
      if (lastLine(fs.readFileSync(runnerFile, 'utf8')) === lastLine(RUNNER_SCRIPT)) return;
    } catch { /* missing */ }
    fs.mkdirSync(path.dirname(runnerFile), { recursive: true });
    const tmp = `${runnerFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, RUNNER_SCRIPT, { mode: 0o644 });
    fs.renameSync(tmp, runnerFile);
  }
  const ensureDir = (p: EnvPath) => { if ('lesson' in p) fs.mkdirSync(dirOf(p), { recursive: true }); };

  return {
    key: 'local',
    kind: 'local',
    async prepare() { writeRunner(); },
    uv(dir, args) {
      ensureDir(dir);
      // turbopackIgnore: uv is not part of the build.
      return trackUv(spawn(/*turbopackIgnore: true*/ opts.uvBin ?? cachedUv() ?? 'uv', args, { cwd: dirOf(dir), env: env(), stdio: ['pipe', 'pipe', 'pipe'] }));
    },
    runner(envDir, cwd) {
      writeRunner(); // also here, so a caller that skipped prepare() still works
      ensureDir(cwd);
      const python = path.join(dirOf(envDir), '.venv', 'bin', 'python');
      return spawn(/*turbopackIgnore: true*/ python, ['-u', runnerFile], { cwd: dirOf(cwd), env: env(), stdio: ['pipe', 'pipe', 'pipe'] });
    },
    show: (p) => ('abs' in p ? p.abs : path.join(home, 'lessons', lessonId(p.lesson)).replace(os.homedir() + path.sep, '~/')),
    async exists(dir, file) {
      checkFile(file);
      return fs.existsSync(path.join(dirOf(dir), file));
    },
    async remove(dir, names) {
      for (const n of names) if (!OWNED.includes(n)) throw new Error(`refusing to remove ${n}`);
      for (const n of names) fs.rmSync(path.join(dirOf(dir), n), { recursive: true, force: true });
    },
  };
}

const prepared = new Map<string, Promise<void>>();
/** Forgets which hosts are prepared (tests). */
export function resetPrepared() { prepared.clear(); }

/** An SSH host. `deps` (tests) replace the helper install and the remote shell. */
export function sshMachine(host: string, installId: string, deps: { ensure?: (host: string) => Promise<void>; run?: RemoteRun } = {}): RunMachine {
  const ensure = deps.ensure ?? ((h: string) => ensureHelper(h));
  const run = deps.run ?? sshRun;
  const pathArg = (p: EnvPath) => ('abs' in p ? p.abs : `lessons/${lessonId(p.lesson)}`);
  // ~ stays bare so the remote shell expands it; everything else is quoted.
  const remote = (p: EnvPath, file: string) =>
    'abs' in p ? shellQuote(`${p.abs.replace(/\/+$/, '')}/${file}`) : `~/.lerna-remote/${shellQuote(installId)}/lessons/${shellQuote(lessonId(p.lesson))}/${shellQuote(file)}`;
  const spawnSsh = (tool: 'uv' | 'runner', dir: string, args: string[]) =>
    spawn('ssh', sshExecArgs(host, installId, tool, dir, args, sshControlDir()), { cwd: lernaHome(), env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });

  return {
    key: `ssh:${host}`,
    kind: 'ssh',
    prepare() {
      const k = `${host}\0${installId}`;
      let p = prepared.get(k);
      if (!p) {
        p = ensure(host);
        prepared.set(k, p);
        p.catch(() => { if (prepared.get(k) === p) prepared.delete(k); });
      }
      return p;
    },
    uv: (dir, args) => trackUv(spawnSsh('uv', pathArg(dir), args)),
    runner: (env, cwd) => spawnSsh('runner', pathArg(cwd), [pathArg(env)]),
    show: (p) => ('abs' in p ? p.abs : `~/.lerna-remote/${installId}/lessons/${lessonId(p.lesson)}`),
    async exists(dir, file) {
      checkFile(file);
      const r = await run(host, `test -e ${remote(dir, file)}`);
      if (r.code === 0) return true;
      if (r.code === 1) return false;
      // ssh failed (255) or timed out (null): not knowing must not read as "absent", or a project folder could be taken for a plain one.
      const why = r.stderr.trim().split('\n')[0]?.trim() || (r.code == null ? 'no answer' : `exit ${r.code}`);
      throw new Error(`Couldn't check ${file} on the server: ${why}`);
    },
    async remove(dir, names) {
      for (const n of names) if (!OWNED.includes(n)) throw new Error(`refusing to remove ${n}`);
      if (!names.length) return;
      const r = await run(host, `rm -rf -- ${names.map((n) => remote(dir, n)).join(' ')}`);
      if (r.code !== 0) throw new Error(`could not remove ${names.join(', ')}: ${r.stderr.trim() || `exit ${r.code}`}`);
    },
  };
}

export type UvCheck = { ok: boolean; version: string | null; fix: string | null };

export const installFix = (m: RunMachine) =>
  `Install uv on ${m.kind === 'ssh' ? 'the server' : 'this computer'}: curl -LsSf https://astral.sh/uv/install.sh | sh`;

/** `uv --version` on the machine, 15 s at most. Never throws. */
export async function checkUv(m: RunMachine): Promise<UvCheck> {
  const fail = (fix: string): UvCheck => ({ ok: false, version: null, fix });
  try {
    await m.prepare();
  } catch (e) {
    return fail(`Couldn't set up the server: ${e instanceof Error ? e.message : String(e)}`);
  }
  return new Promise<UvCheck>((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const finish = (r: UvCheck) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let child: ChildProcessWithoutNullStreams;
    try {
      child = m.uv({ abs: '/' }, ['--version']);
    } catch (e) {
      return resolve(fail(`Couldn't run uv: ${e instanceof Error ? e.message : String(e)}`));
    }
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(fail('uv did not answer within 15 seconds.')); }, 15_000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.stdin.on('error', () => {});
    child.stdin.end();
    child.on('error', (e: NodeJS.ErrnoException) =>
      finish(e.code === 'ENOENT' && m.kind === 'local' ? fail(installFix(m)) : fail(`Couldn't run uv: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) {
        const version = out.trim().replace(/^uv\s+/, '').split(/\s+/)[0] || null;
        return finish({ ok: true, version, fix: null });
      }
      if (code === 127) return finish(fail(installFix(m)));
      finish(fail(`uv --version failed (exit ${code})${err.trim() ? `: ${err.trim().slice(0, 200)}` : ''}`));
    });
  });
}

export function machineForConfig(cfg: ClaudeConfig): RunMachine {
  return cfg.transport === 'ssh' ? sshMachine(cfg.host, cfg.installId) : localMachine();
}

export function machineFor(getSetting: (k: string) => string | null): RunMachine {
  // Same rule as claudeConfig / machineOf: SSH only with a host and an install id.
  const host = getSetting('ssh_host');
  const installId = getSetting('install_id');
  return machineForConfig(getSetting('claude_transport') === 'ssh' && host && installId
    ? { transport: 'ssh', host, installId }
    : { transport: 'local', claudePath: getSetting('claude_path') || null });
}
