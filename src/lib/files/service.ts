import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Repo } from '@/lib/db/repo';
import type { ClaudeConfig } from '@/lib/health';
import type { RemoteRun } from '@/lib/claude/remote/helper';
import type { Folder, LessonFile } from '@/lib/types';
import { FolderError, MAX_FOLDERS, checkFolders } from '@/lib/folders';
import { BusyError } from '@/lib/lesson/service';
import type { FilesHost } from '@/lib/files/host';
import { fileKind, safeName, uniqueName } from '@/lib/files/kinds';
import { LIMITS, findPaths, normalizePath } from '@/lib/files/paths';

export type AddResult = { files: LessonFile[]; folders: Folder[]; errors: { path: string; error: string }[] };

const HEAD_BYTES = 8192;
const mb = (n: number) => `${n / (1024 * 1024)} MB`;

/** A refusal shown to the reader for one file or path. */
class FileRefusal extends Error {}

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
  /** For tests: the ssh runner used to check a folder on the server. */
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
    if (bytes.length > LIMITS.fileBytes) throw new FileRefusal(`Too large (over ${mb(LIMITS.fileBytes)}): ${shown}`);
    const existing = repo.listLessonFiles(lessonId);
    const total = existing.reduce((n, f) => n + f.size, 0);
    if (total + bytes.length > LIMITS.lessonBytes) throw new FileRefusal(`This lesson's files would pass ${mb(LIMITS.lessonBytes)}: ${shown}`);
    const base = safeName(rawName);
    const kind = base && fileKind(base, bytes.subarray(0, HEAD_BYTES));
    if (!base || !kind) throw new FileRefusal(`Lerna can't read this kind of file: ${shown}`);
    const name = uniqueName(base, new Set(existing.map((f) => f.name.toLowerCase())), { ignoreCase: true });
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
    const folders = repo.listFolders(lessonId);
    // Already attached, or inside a folder Claude can read now: nothing to add (keep it as it is).
    if (folders.some((f) => f.path === checked.path)) return;
    if (repo.usableFolders(lessonId).some((f) => within(checked.path, f.path))) return;
    if (folders.length >= MAX_FOLDERS) throw new FolderError(`A lesson can have at most ${MAX_FOLDERS} folders`);
    repo.addFolder(lessonId, checked.path, false);
    repo.dropSessions(lessonId); // the runs' folder list changed, as with replaceFolders
  }

  // The server's home folder (real path), per machine: the part of a files folder before /.lerna-remote/.
  const serverHomes = new Map<string, string>();
  function rememberHome(machine: string, filesDir: string) {
    const at = filesDir.indexOf('/.lerna-remote/');
    if (machine !== local.machine && at > 0) serverHomes.set(machine, filesDir.slice(0, at));
  }
  async function serverHome(lessonId: string): Promise<string | null> {
    const run = deps.runHost();
    if (!serverHomes.has(run.machine)) {
      try {
        rememberHome(run.machine, await run.dir(lessonId));
      } catch (err) {
        console.error("[files] couldn't find the server's home folder", err);
      }
    }
    return serverHomes.get(run.machine) ?? null;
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
  async function prune(lessonId: string, run: FilesHost, keep: Set<string>): Promise<void> {
    let temps = false;
    for (const n of await run.list(lessonId)) {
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
     * Paths in `text` the reader should be asked about: they exist on this Mac (or, with SSH, aren't a file
     * here and may be a server folder) and Lerna can't read them yet (not inside a usable folder, not a
     * file already added from that path).
     */
    async needsAsking(lessonId: string, text: string): Promise<{ path: string; kind: 'file' | 'folder' }[]> {
      const ssh = deps.config().transport === 'ssh';
      const found = findPaths(text);
      // Over SSH, `~/…` is the server's home: compare with the attached folders' real server paths.
      const srvHome = ssh && found.some((r) => serverForm(r).startsWith('~')) ? await serverHome(lessonId) : null;
      const onServer = (raw: string) => {
        const p = serverForm(raw);
        if (!srvHome || !p.startsWith('~')) return p;
        return p === '~' ? srvHome : path.posix.join(srvHome, p.slice(2));
      };
      const folders = repo.usableFolders(lessonId).map((f) => f.path);
      const sources = new Set(repo.listLessonFiles(lessonId).map((f) => f.sourcePath).filter((p): p is string => !!p));
      const out: { path: string; kind: 'file' | 'folder' }[] = [];
      const seen = new Set<string>();
      for (const raw of found) {
        const abs = normalizePath(raw, home());
        const mac = onMac(abs);
        let kind: 'file' | 'folder';
        let key: string;
        if (mac?.st.isFile()) {
          kind = 'file';
          key = mac.real;
          if (sources.has(mac.real)) continue;
        } else if (ssh) {
          kind = 'folder';
          key = onServer(raw);
        } else if (mac?.st.isDirectory()) {
          kind = 'folder';
          key = mac.real;
        } else {
          continue;
        }
        const candidates = ssh ? [key, abs, onServer(raw)] : [key, abs];
        if (folders.some((f) => candidates.some((c) => within(c, f)))) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ path: raw, kind });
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
        rememberHome(run.machine, dir);
        if (run.machine !== local.machine) await prune(lessonId, run, new Set(files.map((f) => f.name)));
        const listed: LessonFile[] = [];
        for (const f of files) {
          if (!f.machines.includes(run.machine)) {
            try {
              const bytes = fs.readFileSync(path.join(await local.dir(lessonId), f.name));
              await run.put(lessonId, f.name, bytes);
              repo.markFileOn(lessonId, f.name, run.machine);
            } catch (err) {
              console.error(`[files] couldn't copy ${f.name} for the run`, err);
              continue;
            }
          }
          listed.push(f);
        }
        if (!listed.length) return { readDir: null, system: '', sessionsDropped };
        const lines = listed.map((f) => `${path.posix.join(dir, f.name)} (${f.kind}, ${sizeText(f.size)})`);
        return {
          readDir: dir,
          sessionsDropped,
          system: `\n\n<lesson-files>\nThe reader added these files to the lesson; read them when relevant:\n${lines.join('\n')}\n</lesson-files>`,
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
