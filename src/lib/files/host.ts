import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sshRun, type RemoteRun } from '@/lib/claude/remote/helper';
import { shellQuote } from '@/lib/claude/transport';
import { lernaHome } from '@/lib/paths';
import { safeName } from '@/lib/files/kinds';

/** Where a lesson's files live on one machine: this computer or the SSH server. */
export type FilesHost = {
  machine: string;
  /** The lesson's files folder as an absolute real path, created if missing. */
  dir(lessonId: string): Promise<string>;
  put(lessonId: string, name: string, bytes: Buffer): Promise<void>;
  remove(lessonId: string, name: string): Promise<void>;
  has(lessonId: string, name: string): Promise<boolean>;
  /** Every entry name in the files folder (temp files included); [] when the folder doesn't exist. */
  list(lessonId: string): Promise<string[]>;
  /** Deletes leftover `.tmp-*` uploads in the files folder. */
  removeTemps(lessonId: string): Promise<void>;
};

// Where the files folder lives, on both machines: `lessons/<lessonId>/files` inside the lesson's own folder
// (LERNA_HOME on this Mac, ~/.lerna-remote/<installId> on the server), which is also the folder code runs
// use when no project folder is set. That is on purpose: code run there may read the files (and can write
// into the folder too); on the server, prepare() prunes names that aren't lesson files before each run,
// and Claude's access stays read-only either way.
const TMP = '.tmp-';
const LIST_MARK = 'LERNA-FILES-LIST';

const PUT_TIMEOUT_MS = 120_000;

function checkLesson(lessonId: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(lessonId)) throw new Error('Not a valid lesson id');
}
function checkName(name: string) {
  if (safeName(name) !== name) throw new Error('Not a valid file name');
}

export function localFilesHost(): FilesHost {
  const dir = async (lessonId: string) => {
    checkLesson(lessonId);
    const d = path.join(lernaHome(), 'lessons', lessonId, 'files');
    fs.mkdirSync(d, { recursive: true });
    return fs.realpathSync(d);
  };
  return {
    machine: 'local',
    dir,
    async put(lessonId, name, bytes) {
      checkName(name);
      const d = await dir(lessonId);
      const tmp = path.join(d, `${TMP}${crypto.randomBytes(6).toString('hex')}`);
      try {
        fs.writeFileSync(tmp, bytes);
        fs.renameSync(tmp, path.join(d, name));
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
    },
    async remove(lessonId, name) {
      checkName(name);
      fs.rmSync(path.join(await dir(lessonId), name), { force: true });
    },
    async has(lessonId, name) {
      checkName(name);
      return fs.existsSync(path.join(await dir(lessonId), name));
    },
    async list(lessonId) {
      checkLesson(lessonId);
      try {
        return fs.readdirSync(path.join(lernaHome(), 'lessons', lessonId, 'files'));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw e;
      }
    },
    async removeTemps(lessonId) {
      const d = await dir(lessonId);
      for (const n of fs.readdirSync(d)) if (n.startsWith(TMP)) fs.rmSync(path.join(d, n), { force: true });
    },
  };
}

export function sshFilesHost(host: string, installId: string, run: RemoteRun = sshRun): FilesHost {
  const rel = (lessonId: string) => {
    checkLesson(lessonId);
    return `"$HOME"/.lerna-remote/${shellQuote(installId)}/lessons/${shellQuote(lessonId)}/files`;
  };
  const fail = (what: string, r: { code: number | null; stderr: string }) =>
    new Error(`${what}: ${(r.stderr.trim().split('\n')[0] || `exit ${r.code}`).slice(0, 300)}`);
  return {
    machine: `ssh:${host}`,
    async dir(lessonId) {
      const d = rel(lessonId);
      const r = await run(host, `mkdir -p ${d} && cd -P ${d} && pwd -P`);
      const real = r.stdout.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.startsWith('/')).at(-1);
      if (r.code !== 0 || !real) throw fail("Couldn't prepare the files folder on the server", r);
      return real;
    },
    async put(lessonId, name, bytes) {
      checkName(name);
      const d = rel(lessonId);
      const tmp = `${d}/${shellQuote(`${TMP}${crypto.randomBytes(6).toString('hex')}`)}`;
      const r = await run(host, `mkdir -p ${d} && base64 -d > ${tmp} && [ "$(wc -c < ${tmp} | tr -d ' ')" -eq ${bytes.length} ] && mv -f ${tmp} ${d}/${shellQuote(name)}`, bytes.toString('base64'), PUT_TIMEOUT_MS);
      if (r.code !== 0) throw fail("Couldn't copy the file to the server", r);
    },
    async remove(lessonId, name) {
      checkName(name);
      const r = await run(host, `rm -f ${rel(lessonId)}/${shellQuote(name)}`);
      if (r.code !== 0) throw fail("Couldn't remove the file on the server", r);
    },
    async has(lessonId, name) {
      checkName(name);
      const r = await run(host, `test -f ${rel(lessonId)}/${shellQuote(name)}`);
      if (r.code === 0) return true;
      if (r.code === 1) return false;
      throw fail("Couldn't check the file on the server", r);
    },
    async list(lessonId) {
      // A marker line first: a login banner may print before it. ls -A1 prints one name per line.
      const r = await run(host, `echo ${LIST_MARK}; if cd ${rel(lessonId)} 2>/dev/null; then ls -A1; fi`);
      if (r.code !== 0) throw fail("Couldn't list the files on the server", r);
      const lines = r.stdout.split('\n').map((l) => l.replace(/\r$/, ''));
      const at = lines.lastIndexOf(LIST_MARK);
      if (at < 0) throw fail("Couldn't list the files on the server", r);
      return lines.slice(at + 1).filter((l) => l !== '');
    },
    async removeTemps(lessonId) {
      const r = await run(host, `rm -f ${rel(lessonId)}/${shellQuote(TMP)}*`);
      if (r.code !== 0) throw fail("Couldn't clean up the files folder on the server", r);
    },
  };
}
