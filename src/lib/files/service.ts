import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Repo } from '@/lib/db/repo';
import type { ClaudeConfig } from '@/lib/health';
import type { RemoteRun } from '@/lib/claude/remote/helper';
import type { Folder, LessonFile } from '@/lib/types';
import { FolderError, MAX_FOLDERS, checkFolders, remotePathArg, tooBroad } from '@/lib/folders';
import { isSecretPath } from '@/lib/claude/args';
import { sshRun } from '@/lib/claude/remote/helper';
import { BusyError } from '@/lib/lesson/service';
import type { FilesHost } from '@/lib/files/host';
import { fileKind, safeName, uniqueName } from '@/lib/files/kinds';
import { findPaths, normalizePath } from '@/lib/files/paths';
import { LIMITS, mb } from '@/lib/files/limits';

export type AddResult = { files: LessonFile[]; folders: Folder[]; errors: { path: string; error: string }[] };

const HEAD_BYTES = 8192;

/** A refusal shown to the reader for one file or path. */
class FileRefusal extends Error {}

/** Claude's Read denies cover these (SECRET_PATTERNS); a copy under a cleaned name would not be, so none is made. */
const secretRefusal = (name: string) => new FileRefusal(`Lerna doesn't read secret files like this one: ${name}`);
/** A bare file name checked as a path, so the `**\/…` patterns match it. */
const secretName = (name: string) => isSecretPath(`/x/${name}`);

const DIRS_MARK = 'LERNA-DIRS';

/** `a` is `b` or inside it. */
const within = (a: string, b: string) => a === b || a.startsWith(b.endsWith('/') ? b : `${b}/`);

function sizeText(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Reads a regular file at a real path (no symlinks left), refusing anything else (devices, sockets,
 * FIFOs: opened non-blocking so a FIFO cannot hang). Size is checked from the open file before reading.
 */
function readRegular(real: string, shown: string, name: string): Buffer {
  let fd: number;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch {
    throw new FileRefusal(`No such file or folder: ${shown}`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new FileRefusal(`No such file or folder: ${shown}`);
    if (st.size > LIMITS.fileBytes) throw new FileRefusal(`Too large (over ${mb(LIMITS.fileBytes)}): ${name}`);
    // Read to the end, capped: the file may have grown since fstat.
    const chunks: Buffer[] = [];
    let got = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(Math.max(st.size - got, 0) + 65536, LIMITS.fileBytes + 1 - got));
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) break;
      chunks.push(chunk.subarray(0, n));
      got += n;
      if (got > LIMITS.fileBytes) throw new FileRefusal(`Too large (over ${mb(LIMITS.fileBytes)}): ${name}`);
    }
    return Buffer.concat(chunks, got);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Lesson files: what Lerna may read besides the lesson's folders. Files the reader drops or allows are
 * copied into the lesson's files folder (this Mac's copy is the source of truth; the SSH server gets one
 * too); folders the reader allows are attached read-only through the usual folder checks. Nothing else
 * becomes readable.
 */
export function createFilesService(deps: {
  repo: Repo;
  local: FilesHost;
  runHost: () => FilesHost;
  config: () => ClaudeConfig;
  home?: string;
  isBusy?: (lessonId: string) => boolean;
  /** For tests: the ssh runner used to check folders on the server. */
  remoteRun?: RemoteRun;
}) {
  const { repo, local } = deps;
  const home = () => deps.home ?? os.homedir();

  // One change at a time per lesson, so two adds can't pick the same name and overwrite each other's copy.
  const chains = new Map<string, Promise<unknown>>();
  function serial<T>(lessonId: string, fn: () => Promise<T>): Promise<T> {
    const next = (chains.get(lessonId) ?? Promise.resolve()).then(fn, fn);
    const tail = next.catch(() => {});
    chains.set(lessonId, tail);
    void tail.then(() => { if (chains.get(lessonId) === tail) chains.delete(lessonId); });
    return next;
  }

  const result = (lessonId: string, errors: AddResult['errors']): AddResult =>
    ({ files: repo.listLessonFiles(lessonId), folders: repo.folderStatus(lessonId), errors });

  /** Checks and stores one file's bytes: Mac copy first, then the run machine's when it is another one. */
  async function store(lessonId: string, rawName: string, bytes: Buffer, sourcePath: string | null): Promise<void> {
    const shown = safeName(rawName) ?? rawName;
    const base = safeName(rawName);
    if (secretName(rawName) || (base && secretName(base))) throw secretRefusal(path.posix.basename(rawName) || rawName);
    if (bytes.length > LIMITS.fileBytes) throw new FileRefusal(`Too large (over ${mb(LIMITS.fileBytes)}): ${shown}`);
    const existing = repo.listLessonFiles(lessonId);
    const total = existing.reduce((n, f) => n + f.size, 0);
    if (total + bytes.length > LIMITS.lessonBytes) throw new FileRefusal(`This lesson's files would pass ${mb(LIMITS.lessonBytes)}: ${shown}`);
    const kind = base && fileKind(base, bytes.subarray(0, HEAD_BYTES));
    if (!base || !kind) throw new FileRefusal(`Lerna can't read this kind of file: ${shown}`);
    const name = uniqueName(base, new Set(existing.map((f) => f.name.toLowerCase())), { ignoreCase: true });
    if (secretName(name)) throw secretRefusal(path.posix.basename(rawName) || rawName);
    await local.put(lessonId, name, bytes);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    try {
      repo.addLessonFile(lessonId, { name, size: bytes.length, kind, sha256, sourcePath, machines: [local.machine] });
    } catch (err) {
      await local.remove(lessonId, name).catch(() => {});
      throw err;
    }
    // The first file brings the files folder into the runs' read-only folders: the next prepare() drops
    // the sessions (not now: a running turn would write its session id back over the drop).
    if (!existing.length) repo.markFilesStale(lessonId);
    const run = deps.runHost();
    if (run.machine === local.machine) return;
    try {
      await run.put(lessonId, name, bytes);
      repo.markFileOn(lessonId, name, run.machine);
    } catch (err) {
      // Left for prepare() to copy before the next run there.
      console.error('[files] copy to the server failed; it will be copied before the next run', err);
    }
  }

  /** Attaches a folder read-only, checked where Claude runs. `p` is the path to check there. */
  async function attach(lessonId: string, p: string): Promise<void> {
    const busy = () => { if (deps.isBusy?.(lessonId)) throw new BusyError(); };
    busy();
    const [checked] = await checkFolders([{ path: p, writable: false }], deps.config(), deps.remoteRun);
    busy(); // the check may have taken a while over SSH
    if (isSecretPath(checked.path)) throw secretRefusal(p);
    const folders = repo.listFolders(lessonId);
    // Already attached, or inside a folder Claude can read now: nothing to add (keep it as it is).
    if (folders.some((f) => f.path === checked.path)) return;
    if (repo.usableFolders(lessonId).some((f) => within(checked.path, f.path))) return;
    if (folders.length >= MAX_FOLDERS) throw new FolderError(`A lesson can have at most ${MAX_FOLDERS} folders`);
    repo.addFolder(lessonId, checked.path, false);
    repo.dropSessions(lessonId); // the runs' folder list changed, as with replaceFolders
  }

  /**
   * Which of these server paths (absolute or `~/…`) are folders on the server, and the server's home
   * folder (real path): one ssh command. Null when the server can't be reached.
   */
  async function serverFolders(paths: string[]): Promise<{ isDir: boolean[]; home: string } | null> {
    const cfg = deps.config();
    if (cfg.transport !== 'ssh') return null;
    const tests = paths.map((p) => (/[\n\r\0]/.test(p) ? 'echo n' : `if test -d ${remotePathArg(p)}; then echo y; else echo n; fi`));
    try {
      // A marker line first: a login banner may print before it.
      const r = await (deps.remoteRun ?? sshRun)(cfg.host, [`echo ${DIRS_MARK}`, ...tests, 'cd && pwd -P'].join('; '));
      const lines = r.stdout.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l !== '');
      const out = lines.slice(lines.lastIndexOf(DIRS_MARK) + 1);
      if (r.code !== 0 || !lines.includes(DIRS_MARK) || out.length !== paths.length + 1 || !out.at(-1)!.startsWith('/')) {
        throw new Error((r.stderr.trim().split('\n')[0] || `exit ${r.code}`).slice(0, 300));
      }
      return { isDir: out.slice(0, -1).map((l) => l === 'y'), home: out.at(-1)! };
    } catch (err) {
      console.error("[files] couldn't check the pasted paths on the server; not asking about them", err);
      return null;
    }
  }

  /** The path as written, made absolute for the server: quotes, escapes and file:// undone, `~` kept. */
  function serverForm(raw: string): string {
    const marker = '/\0home';
    const p = normalizePath(raw, marker);
    if (p === marker) return '~';
    return p.startsWith(`${marker}/`) ? `~/${p.slice(marker.length + 1)}` : p;
  }

  /** Real path and stat on this Mac, or null when there is nothing there. */
  function onMac(abs: string): { real: string; st: fs.Stats } | null {
    try {
      const real = fs.realpathSync(abs);
      return { real, st: fs.statSync(real) };
    } catch {
      return null;
    }
  }

  /**
   * On the server: deletes entries that aren't lesson files (one removed while the server was unreachable,
   * upload leftovers), so only the lesson's files are readable there. Names that safeName wouldn't produce
   * are never passed to remove (Lerna didn't write them).
   */
  async function prune(lessonId: string, run: FilesHost, listing: string[], keep: Set<string>): Promise<void> {
    let temps = false;
    for (const n of listing) {
      if (n.startsWith('.tmp-')) temps = true;
      else if (!keep.has(n) && safeName(n) === n) {
        try { await run.remove(lessonId, n); } catch (err) { console.error(`[files] couldn't remove ${n} on the server`, err); }
      }
    }
    if (temps) {
      try { await run.removeTemps(lessonId); } catch (err) { console.error('[files] couldn\'t clean up the server files folder', err); }
    }
  }

  return {
    addUploads(lessonId: string, uploads: { name: string; data: string }[]): Promise<AddResult> {
      return serial(lessonId, async () => {
        const errors: AddResult['errors'] = [];
        for (const u of uploads) {
          try {
            // Base64 is 4 chars per 3 bytes: refuse an obviously oversized upload before decoding it.
            if (Math.floor((u.data.length * 3) / 4) > LIMITS.fileBytes + 2) {
              throw new FileRefusal(`Too large (over ${mb(LIMITS.fileBytes)}): ${safeName(u.name) ?? u.name}`);
            }
            await store(lessonId, u.name, Buffer.from(u.data, 'base64'), null);
          } catch (err) {
            if (!(err instanceof FileRefusal)) throw err;
            errors.push({ path: u.name, error: err.message });
          }
        }
        return result(lessonId, errors);
      });
    },

    /**
     * Paths the reader allowed (as written). A regular file on this Mac is copied in (symlinks resolved;
     * its real path kept as the source); anything else is attached as a read-only folder where Claude runs.
     * Throws BusyError before attaching a folder while a turn runs.
     */
    allow(lessonId: string, paths: string[]): Promise<AddResult> {
      return serial(lessonId, async () => {
        const errors: AddResult['errors'] = [];
        const ssh = deps.config().transport === 'ssh';
        for (const raw of paths) {
          try {
            const abs = normalizePath(raw, home());
            const mac = onMac(abs);
            if (isSecretPath(abs) || (mac && isSecretPath(mac.real))) throw secretRefusal(raw);
            if (mac?.st.isFile()) {
              const bytes = readRegular(mac.real, raw, path.basename(mac.real));
              await store(lessonId, path.basename(mac.real), bytes, mac.real);
            } else if (ssh) {
              await attach(lessonId, serverForm(raw));
            } else if (mac?.st.isDirectory()) {
              await attach(lessonId, mac.real);
            } else {
              throw new FileRefusal(`No such file or folder: ${raw}`);
            }
          } catch (err) {
            if (!(err instanceof FileRefusal) && !(err instanceof FolderError)) throw err;
            errors.push({ path: raw, error: err.message });
          }
        }
        return result(lessonId, errors);
      });
    },

    /** Removes a lesson file: the Mac copy, and the run machine's copy when it can be reached. */
    remove(lessonId: string, name: string): Promise<void> {
      return serial(lessonId, async () => {
        if (!repo.removeLessonFile(lessonId, name)) return;
        // The last file takes the files folder out of the runs' read-only folders (see store()).
        if (!repo.listLessonFiles(lessonId).length) repo.markFilesStale(lessonId);
        await local.remove(lessonId, name);
        const run = deps.runHost();
        if (run.machine === local.machine) return;
        try {
          await run.remove(lessonId, name);
        } catch (err) {
          console.error('[files] removing the server copy failed', err);
        }
      });
    },

    /**
     * Paths in `text` the reader should be asked about: they exist (a file on this Mac; a folder on this Mac,
     * or with SSH on the server, checked in one ssh command) and Lerna can't read them yet (not inside a
     * usable folder, not a file already added from that path). Never secret paths, the whole disk, the home
     * folder or a folder above it (they'd be refused).
     */
    async needsAsking(lessonId: string, text: string): Promise<{ path: string; kind: 'file' | 'folder' }[]> {
      const ssh = deps.config().transport === 'ssh';
      const macHome = onMac(home())?.real ?? home();
      const folders = repo.usableFolders(lessonId).map((f) => f.path);
      const sources = new Set(repo.listLessonFiles(lessonId).map((f) => f.sourcePath).filter((p): p is string => !!p));
      // Per path, in order: the keys to compare with attached folders, or (SSH) the server path to check.
      const found: { raw: string; kind: 'file' | 'folder'; keys: string[] | null; server?: string }[] = [];
      for (const raw of findPaths(text)) {
        const abs = normalizePath(raw, home());
        if (isSecretPath(abs)) continue;
        const mac = onMac(abs);
        if (mac && isSecretPath(mac.real)) continue;
        if (mac?.st.isFile()) {
          if (!sources.has(mac.real)) found.push({ raw, kind: 'file', keys: [mac.real, abs] });
        } else if (ssh) {
          found.push({ raw, kind: 'folder', keys: null, server: serverForm(raw) });
        } else if (mac?.st.isDirectory() && !tooBroad(mac.real, macHome)) {
          found.push({ raw, kind: 'folder', keys: [mac.real, abs] });
        }
      }
      const pending = found.filter((f) => f.server !== undefined);
      const checked = pending.length ? await serverFolders(pending.map((f) => f.server!)) : null;
      pending.forEach((f, i) => {
        if (!checked?.isDir[i]) return;
        const p = f.server!;
        // `~/…` is the server's home: compare with the attached folders' real server paths.
        const at = p === '~' ? checked.home : p.startsWith('~/') ? path.posix.join(checked.home, p.slice(2)) : p;
        if (!tooBroad(at, checked.home) && !isSecretPath(at)) f.keys = [at];
      });
      const out: { path: string; kind: 'file' | 'folder' }[] = [];
      const seen = new Set<string>();
      for (const f of found) {
        if (!f.keys) continue;
        if (folders.some((d) => f.keys!.some((c) => within(c, d)))) continue;
        if (seen.has(f.keys[0])) continue;
        seen.add(f.keys[0]);
        out.push({ path: f.raw, kind: f.kind });
      }
      return out;
    },

    /**
     * Before a run: copies files the run machine lacks from the Mac copy, and returns that machine's files
     * folder (null without files) and the system-prompt block listing each file there.
     */
    prepare(lessonId: string): Promise<{ readDir: string | null; system: string; sessionsDropped: boolean }> {
      return serial(lessonId, async () => {
        // The files folder appeared or went away since the last run: sessions made with the old folders go.
        const sessionsDropped = repo.takeFilesStale(lessonId);
        if (sessionsDropped) repo.dropSessions(lessonId);
        const files = repo.listLessonFiles(lessonId);
        if (!files.length) return { readDir: null, system: '', sessionsDropped };
        const run = deps.runHost();
        const dir = await run.dir(lessonId);
        // On the server, its listing decides what is there (it may have been wiped, or the host alias now
        // points at another machine), not what was recorded.
        let present: Set<string> | null = null;
        if (run.machine !== local.machine) {
          const listing = await run.list(lessonId);
          await prune(lessonId, run, listing, new Set(files.map((f) => f.name)));
          present = new Set(listing);
        }
        for (const f of files) {
          // There only when listed AND recorded as sent to this machine: a listed copy Lerna didn't send there
          // may be an older file of the same name (replaced while this server was away), so it is sent again.
          if ((!present || present.has(f.name)) && f.machines.includes(run.machine)) continue;
          try {
            const bytes = fs.readFileSync(path.join(await local.dir(lessonId), f.name));
            await run.put(lessonId, f.name, bytes);
            repo.markFileOn(lessonId, f.name, run.machine);
          } catch (err) {
            // Fail the turn (it can be retried) rather than run without a file the reader added.
            console.error(`[files] couldn't copy ${f.name} for the run`, err);
            throw new Error(`Couldn't copy this lesson's files to the server: ${f.name}: ${(err as Error).message}`);
          }
        }
        const lines = files.map((f) => `${path.posix.join(dir, f.name)} (${f.kind}, ${sizeText(f.size)})${f.sourcePath ? ` \u2014 the reader's ${f.sourcePath}` : ''}`);
        return {
          readDir: dir,
          sessionsDropped,
          system: `\n\n<lesson-files>\nThe reader added these files to the lesson; read them when relevant:\n${lines.join('\n')}\nWhen the reader names one of those original paths, read the copy listed here. If something the reader names isn't readable, say they can drop the file into the lesson or allow it when Lerna asks; never suggest commands such as /add-dir.\n</lesson-files>`,
        };
      });
    },

    /** The "I added …" / "I removed …" line for the next turn, and the last note it covers. */
    takeNoteLine(lessonId: string): { line: string; upTo: number } | null {
      const notes = repo.fileNotes(lessonId);
      if (!notes.length) return null;
      const added = notes.filter((n) => n.action === 'added').map((n) => n.name);
      const removed = notes.filter((n) => n.action === 'removed').map((n) => n.name);
      const parts = [];
      if (added.length) parts.push(`I added: ${added.join(', ')}.`);
      if (removed.length) parts.push(`I removed: ${removed.join(', ')}.`);
      return { line: parts.join(' '), upTo: notes.at(-1)!.seq };
    },
  };
}

export type FilesService = ReturnType<typeof createFilesService>;
