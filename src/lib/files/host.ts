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
};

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
      const tmp = path.join(d, `.tmp-${crypto.randomBytes(6).toString('hex')}`);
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
      const tmp = `${d}/${shellQuote(`.tmp-${crypto.randomBytes(6).toString('hex')}`)}`;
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
  };
}
