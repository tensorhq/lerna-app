import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClaudeConfig } from '@/lib/health';
import { shellQuote } from '@/lib/claude/transport';
import { sshRun, type RemoteRun } from '@/lib/claude/remote/helper';
import type { Folder } from '@/lib/types';

/** Most folders one lesson can have, and the longest path accepted. */
export const MAX_FOLDERS = 10;
const MAX_PATH = 4096;

export const TOO_BROAD = 'Pick a project folder, not the whole disk or home folder';

export class FolderError extends Error {
  constructor(message: string) { super(message); this.name = 'FolderError'; }
}

/**
 * Characters that would change the meaning of a permission rule `Read(//<path>/**)`: rule syntax and
 * glob syntax. A folder whose real path has one is refused rather than escaped.
 */
const RULE_UNSAFE = /[(),*?[\]{}\\!\n\r\0]/;
function ruleSafe(real: string, shown: string): string {
  if (RULE_UNSAFE.test(real)) throw new FolderError(`Lerna can't use a folder whose path contains ( ) , * ? [ ] { } \\ or !: ${shown}`);
  return real;
}

/** `{ folders: [{ path, writable }] }`'s list, or null when it isn't one. */
export function parseFolders(v: unknown): Folder[] | null {
  if (!Array.isArray(v) || v.length > MAX_FOLDERS) return null;
  const out: Folder[] = [];
  for (const f of v) {
    if (!f || typeof f.path !== 'string' || typeof f.writable !== 'boolean' || f.path.length > MAX_PATH) return null;
    out.push({ path: f.path.trim(), writable: f.writable });
  }
  return out;
}

/** macOS's data volume: `/Users/me` is also `/System/Volumes/Data/Users/me` (a firmlink, not a symlink). */
const DATA_VOLUME = '/System/Volumes/Data';

/** `a` is `b` or inside it. */
const within = (a: string, b: string) => a === b || b === '/' || a.startsWith(`${b}/`);

/**
 * True for a real path that is the whole disk, the home folder or one of its parents, or the data volume
 * or one of its parents; also under their `/System/Volumes/Data/...` spelling. Path-only (no file system).
 */
export function tooBroad(real: string, home: string): boolean {
  const plain = (p: string) => (p.startsWith(`${DATA_VOLUME}/`) ? p.slice(DATA_VOLUME.length) : p);
  return real === '/' || within(DATA_VOLUME, real) || within(plain(home), plain(real)) || within(home, real);
}

/** device:inode of the home folder and each folder above it (catches the same folder under another path). */
function homeChain(home: string): Set<string> {
  const ids = new Set<string>();
  let dir = safeReal(home);
  for (;;) {
    try { const st = fs.statSync(dir); ids.add(`${st.dev}:${st.ino}`); } catch { /* not there */ }
    const up = path.dirname(dir);
    if (up === dir) return ids;
    dir = up;
  }
}

/**
 * Checks one path on this computer: absolute, existing, a directory, not too broad (the disk, the home
 * folder or a parent of it, the data volume; by path and by device+inode). Returns its real path.
 */
export function checkLocalFolder(p: string, home: string = os.homedir()): string {
  if (p === '~' || p.startsWith('~/')) p = path.join(home, p.slice(1));
  if (!p || !path.isAbsolute(p)) throw new FolderError(`Use a full path, starting with / or ~/: ${p || '(empty)'}`);
  let real: string;
  try {
    real = fs.realpathSync(p);
  } catch {
    throw new FolderError(`No such folder: ${p}`);
  }
  if (!fs.statSync(real).isDirectory()) throw new FolderError(`That's a file, not a folder: ${p}`);
  const st = fs.statSync(real);
  if (tooBroad(real, safeReal(home)) || homeChain(home).has(`${st.dev}:${st.ino}`)) throw new FolderError(TOO_BROAD);
  return ruleSafe(real, p);
}

function safeReal(p: string): string { try { return fs.realpathSync(p); } catch { return path.resolve(p); } }

/**
 * A server path (absolute, `~` or `~/…`) as one shell word: `~/…` is the server's home, which its shell
 * expands from "$HOME"; the rest stays quoted.
 */
export function remotePathArg(p: string): string {
  if (p !== '~' && !p.startsWith('~/')) return shellQuote(p);
  const rest = p.slice(2);
  return rest ? `"$HOME"/${shellQuote(rest)}` : '"$HOME"';
}

/**
 * Checks one path on the SSH host with `test -d`, and returns its real path there (`pwd -P`). The path is
 * shell-quoted, never interpolated. A login banner may print first, so the last two lines are read.
 */
export async function checkRemoteFolder(host: string, p: string, run: RemoteRun = sshRun): Promise<string> {
  const tilde = p === '~' || p.startsWith('~/');
  if (!p || !(p.startsWith('/') || tilde)) throw new FolderError(`Use a full path, starting with / or ~/: ${p || '(empty)'}`);
  if (/[\n\r\0]/.test(p)) throw new FolderError(`No such folder on the server: ${p}`);
  const q = remotePathArg(p);
  let r: Awaited<ReturnType<RemoteRun>>;
  try {
    r = await run(host, `if test -d ${q}; then cd -P -- ${q} && pwd -P && cd && pwd -P; else echo LERNA-NO-DIR; fi`);
  } catch (e) {
    throw new FolderError(`Couldn't check the folder on the server: ${(e as Error).message}`);
  }
  const lines = r.stdout.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l !== '');
  if (lines.at(-1) === 'LERNA-NO-DIR') throw new FolderError(`No such folder on the server: ${p}`);
  if (r.code !== 0 || lines.length < 2) throw new FolderError(`Couldn't check the folder on the server: ${(r.stderr.trim().split('\n')[0] || `exit ${r.code}`).slice(0, 300)}`);
  const [real, home] = lines.slice(-2);
  if (!real.startsWith('/')) throw new FolderError(`Couldn't check the folder on the server: ${p}`);
  if (tooBroad(real, home)) throw new FolderError(TOO_BROAD);
  return ruleSafe(real, p);
}

/**
 * Validates folders where Claude runs (this computer, or the SSH host) and returns them with real paths,
 * duplicates merged (writable wins). Throws FolderError with a message for the owner.
 */
export async function checkFolders(folders: Folder[], config: ClaudeConfig, run?: RemoteRun): Promise<Folder[]> {
  const out = new Map<string, boolean>();
  for (const f of folders) {
    const real = config.transport === 'ssh' ? await checkRemoteFolder(config.host, f.path, run) : checkLocalFolder(f.path);
    out.set(real, (out.get(real) ?? false) || f.writable);
  }
  return [...out].map(([p, writable]) => ({ path: p, writable }));
}

/**
 * Validates a lesson's folder list on save. New folders must pass `checkFolders`. A folder already stored
 * (`stored`) is checked again too, but if it fails (another machine's folder, or gone) it is kept as it is,
 * still unavailable, so the owner can always remove it or change the others. Returns the list and the
 * paths kept unchecked (the repo leaves their machine tag alone).
 */
export async function checkFolderList(folders: Folder[], stored: Set<string>, config: ClaudeConfig, run?: RemoteRun): Promise<{ folders: Folder[]; unchecked: Set<string> }> {
  const out = new Map<string, boolean>();
  const unchecked = new Set<string>();
  for (const f of folders) {
    let real: string;
    try {
      [{ path: real }] = await checkFolders([f], config, run);
      unchecked.delete(real); // checked now, even if a duplicate entry wasn't
    } catch (err) {
      if (!(err instanceof FolderError) || !stored.has(f.path)) throw err;
      real = f.path;
      if (!out.has(real)) unchecked.add(real);
    }
    out.set(real, (out.get(real) ?? false) || f.writable);
  }
  return { folders: [...out].map(([p, writable]) => ({ path: p, writable })), unchecked };
}
