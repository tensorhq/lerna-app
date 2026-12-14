import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lernaHome } from '@/lib/paths';
import { onShutdown } from '@/lib/shutdown';

/**
 * One Lerna server at a time writes ~/.lerna (spec decision 7): `server.lock` holds the owner's pid and port.
 * A lock whose pid is dead is taken over; one held by the current pid is ours (dev HMR rebuilds the server).
 */
export type Holder = { pid: number; port: number | null };
export type Lock = { ok: true; release(): void } | { ok: false; holder: Holder } | { ok: false; error: string };

const tilde = (p: string) => {
  const h = os.homedir();
  return p === h || p.startsWith(h + path.sep) ? `~${p.slice(h.length)}` : p;
};

/** "Lerna can't write to ~/.lerna: EACCES: permission denied, …" (the home shown with `~`). */
export function lockIoError(home: string, e: unknown): string {
  return `Lerna can't write to ${tilde(home)}: ${(e as Error)?.message ?? String(e)}`;
}

const FILE = 'server.lock';

/** The lock file's path for showing to the owner, e.g. `~/.lerna/server.lock`. */
export function lockFileShown(home: string): string {
  return tilde(path.join(home, FILE));
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

function readHolder(file: string): Holder | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Number.isInteger(j?.pid) && j.pid > 0) return { pid: j.pid, port: typeof j.port === 'number' ? j.port : null };
  } catch { /* missing or garbled */ }
  return null;
}

/** Never throws: a home that can't be created or written (EACCES, ENOSPC, read-only) is `{ ok: false, error }`. */
export function acquireLock(home: string, pid: number, port: number | null): Lock {
  try {
    return tryLock(home, pid, port);
  } catch (e) {
    return { ok: false, error: lockIoError(home, e) };
  }
}

function tryLock(home: string, pid: number, port: number | null): Lock {
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, FILE);
  const body = JSON.stringify({ pid, port });
  const release = () => {
    if (readHolder(file)?.pid === pid) fs.rmSync(file, { force: true });
  };
  // Two tries: the second follows removing a stale lock. 'wx' makes creation atomic, so of two servers
  // taking over the same stale lock only one wins.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, body, { flag: 'wx' });
      return { ok: true, release };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const holder = readHolder(file);
    if (holder?.pid === pid) {
      fs.writeFileSync(file, body);
      return { ok: true, release };
    }
    if (holder && isAlive(holder.pid)) return { ok: false, holder };
    fs.rmSync(file, { force: true });
  }
  const holder = readHolder(file);
  return holder ? { ok: false, holder } : { ok: false, holder: { pid: 0, port: null } };
}

export type LockState = { ok: true } | { ok: false; holder: Holder } | { ok: false; error: string };
const g = globalThis as unknown as { __lernaLock?: LockState };

/**
 * This process's claim on the lock, cached per process (shared by the proxy and route bundles through
 * globalThis). While another server holds it (or ~/.lerna can't be written), every call tries again, so
 * closing the other one (or fixing the folder) is enough.
 * Released on exit, SIGINT, SIGTERM and SIGHUP.
 */
export function serverLock(): LockState {
  if (g.__lernaLock?.ok) return g.__lernaLock;
  const port = Number(process.env.PORT) || null;
  const l = acquireLock(lernaHome(), process.pid, port);
  if (l.ok) {
    onShutdown(l.release);
    g.__lernaLock = { ok: true };
  } else {
    g.__lernaLock = 'error' in l ? { ok: false, error: l.error } : { ok: false, holder: l.holder };
  }
  return g.__lernaLock;
}

export const ALREADY_RUNNING = 'Lerna is already running';

/** What a refused API call says: the I/O problem, or that another server holds the lock. */
export function lockRefusal(l: LockState): string {
  return l.ok ? '' : 'error' in l ? l.error : ALREADY_RUNNING;
}
