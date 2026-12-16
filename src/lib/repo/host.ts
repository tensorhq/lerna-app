import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv } from '@/lib/claude/runner';
import { sshRun, type RemoteRun } from '@/lib/claude/remote/helper';
import { shellQuote } from '@/lib/claude/transport';
import { lernaHome } from '@/lib/paths';

export type RunOpts = { env?: Record<string, string>; timeoutMs?: number; cwd?: string };
export type RunResult = { code: number; stdout: string; stderr: string };

/** The machine a clone lives on: this computer or the SSH server. */
export type RepoHost = {
  machine: string;
  root(): Promise<string>;
  run(argv: string[], opts?: RunOpts): Promise<RunResult>;
  readFile(abs: string, maxBytes: number): Promise<Buffer | null>;
};

const OUT_CAP = 64 << 20;

export function localHost(): RepoHost {
  return {
    machine: 'local',
    async root() {
      const dir = path.join(lernaHome(), 'repos');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    },
    run(argv, opts = {}) {
      return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let child;
        try {
          // Own process group, so a timeout can kill git's children too.
          child = spawn(/*turbopackIgnore: true*/ argv[0], argv.slice(1), { cwd: opts.cwd, env: { ...childEnv(), ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        } catch (e) {
          return resolve({ code: 127, stdout, stderr: (e as Error).message });
        }
        child.stdout.setEncoding('utf8').on('data', (d: string) => { if (stdout.length < OUT_CAP) stdout += d; });
        child.stderr.setEncoding('utf8').on('data', (d: string) => { if (stderr.length < 1 << 20) stderr += d; });
        const timer = opts.timeoutMs ? setTimeout(() => {
          stderr += `\nTimed out after ${opts.timeoutMs! / 1000} s`;
          try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }, opts.timeoutMs) : null;
        child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ code: 127, stdout, stderr: stderr || e.message }); });
        // 'close' fires after the process and its pipes are gone, so the caller may rm afterwards.
        child.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
      });
    },
    async readFile(abs, maxBytes) {
      let fd: number | null = null;
      try {
        // Never read through a symlink that leaves the repos folder.
        const root = fs.realpathSync(path.join(lernaHome(), 'repos'));
        if (!fs.realpathSync(abs).startsWith(root + path.sep)) return null;
        fd = fs.openSync(abs, 'r');
        if (!fs.fstatSync(fd).isFile()) return null;
        const buf = Buffer.alloc(maxBytes + 1);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        return buf.subarray(0, n);
      } catch {
        return null;
      } finally {
        if (fd !== null) fs.closeSync(fd);
      }
    },
  };
}

const MARK = 'LERNA-OUT-BEGIN';
const SSH_OUT_CAP = 64 << 20;

/** Drops what the login shell's startup files printed before the command's own output. */
function afterMark(stdout: string): string {
  const lines = stdout.split('\n');
  const i = lines.findIndex((l) => l.replace(/\r$/, '') === MARK);
  return i < 0 ? stdout : lines.slice(i + 1).join('\n');
}

export function sshHost(host: string, installId: string, run: RemoteRun = sshRun): RepoHost {
  let rootDir: string | null = null;
  const self: RepoHost = {
    machine: `ssh:${host}`,
    async root() {
      if (rootDir) return rootDir;
      const rel = `"$HOME"/.lerna-remote/${shellQuote(installId)}/repos`;
      const r = await run(host, `mkdir -p ${rel} && cd -P ${rel} && pwd -P`);
      const real = r.stdout.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.startsWith('/')).at(-1);
      if (r.code !== 0 || !real) throw new Error(`Couldn't prepare the repos folder on the server: ${(r.stderr.trim().split('\n')[0] || `exit ${r.code}`).slice(0, 300)}`);
      return (rootDir = real);
    },
    async run(argv, opts = {}) {
      const env = Object.entries(opts.env ?? {}).map(([k, v]) => `${k}=${shellQuote(v)}`);
      const words = [...(env.length ? ['env', ...env] : []), ...argv.map(shellQuote)].join(' ');
      let cmd = words;
      if (opts.timeoutMs) {
        // The server enforces the timeout (so its processes die, not just ssh): `timeout`, else a watchdog.
        const secs = Math.max(1, Math.ceil(opts.timeoutMs / 1000));
        const script = `if command -v timeout >/dev/null 2>&1; then exec timeout -k 5 ${secs} "$@"; fi; "$@" & c=$!; (sleep ${secs}; kill -9 $c) >/dev/null 2>&1 & w=$!; wait $c; r=$?; kill $w 2>/dev/null; exit $r`;
        cmd = `sh -c ${shellQuote(script)} sh ${words}`;
      }
      const inner = `printf '%s\\n' ${MARK}; ${opts.cwd ? `cd ${shellQuote(opts.cwd)} && ` : ''}${cmd}`;
      try {
        const r = await run(host, `"$SHELL" -lc ${shellQuote(inner)}`, undefined, opts.timeoutMs ? opts.timeoutMs + 20_000 : undefined, SSH_OUT_CAP);
        if (r.truncated) return { code: 255, stdout: '', stderr: 'The output was too large to read.' };
        const timedOut = r.code === 124 || r.code === 137;
        return { code: r.code ?? 1, stdout: afterMark(r.stdout), stderr: timedOut && opts.timeoutMs ? `${r.stderr}\nTimed out after ${opts.timeoutMs / 1000} s` : r.stderr };
      } catch (e) {
        return { code: 255, stdout: '', stderr: (e as Error).message };
      }
    },
    async readFile(abs, maxBytes) {
      try {
        const root = await self.root();
        // The folder is resolved on the server (cd -P) and must be inside the repos folder; the file itself must not be a symlink.
        const script = `p=$1; r=$2; n=$3; d=$(cd -P -- "$(dirname -- "$p")" 2>/dev/null && pwd -P) || exit 3; case "$d/" in "$r"/*) ;; *) exit 4;; esac; f="$d/$(basename -- "$p")"; [ -f "$f" ] && [ ! -L "$f" ] || exit 5; head -c "$n" "$f" | base64`;
        const r = await run(host, `sh -c ${shellQuote(script)} sh ${shellQuote(abs)} ${shellQuote(root)} ${maxBytes + 1}`, undefined, undefined, Math.ceil(((maxBytes + 1) * 4) / 3) + 4096);
        if (r.code !== 0 || r.truncated) return null;
        return Buffer.from(r.stdout.replace(/\s+/g, ''), 'base64');
      } catch {
        return null;
      }
    },
  };
  return self;
}
