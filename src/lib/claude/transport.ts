import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { lernaHome, workspaceDir } from '@/lib/paths';

/**
 * Where `claude` runs. Local spawns the binary here; ssh spawns the system `ssh`, which runs the remote
 * helper (src/lib/claude/remote/lerna-claude.sh) on the host. Either way the args are the same, the
 * prompt goes on stdin and the stream-json reply comes back on stdout.
 */
export type Transport = {
  kind: 'local' | 'ssh';
  spawn(args: string[]): ChildProcessWithoutNullStreams;
  /** The runner queues calls past this many at once. */
  maxConcurrent: number;
};

/**
 * The environment for `claude` children. API keys are dropped so runs use the owner's subscription login;
 * ELECTRON_RUN_AS_NODE (set on the desktop server) is dropped so it can't leak into an Electron app.
 */
export function childEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/** `bin` may be a function: the server resolves the absolute path at each spawn (it can change on Retry). */
export function localTransport(bin: string | (() => string)): Transport {
  return {
    kind: 'local',
    maxConcurrent: Infinity,
    spawn(args) {
      const file = typeof bin === 'function' ? bin() : bin;
      // turbopackIgnore: the claude binary is not part of the build; without it the standalone trace copies the whole project.
      return spawn(/*turbopackIgnore: true*/ file, args, { cwd: workspaceDir(), env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    },
  };
}

/** One argument for a POSIX shell (sh, bash, zsh): single-quoted, `'` as `'\''`. Empty stays an argument. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** ssh has no `host:port` form; `user@host:port` becomes `ssh://user@host:port`. Other forms pass as is. */
export function sshDestination(host: string): string {
  if (host.startsWith('ssh://')) return host;
  return /^[^:\s]+:\d{1,5}$/.test(host) ? `ssh://${host}` : host;
}

/** A host as typed in Settings: a ~/.ssh/config name, `host`, `user@host` or `user@host:port`. Never an option. */
export function validSshHost(host: string): boolean {
  return host.length > 0 && host.length <= 255 && !host.startsWith('-') && /^(ssh:\/\/)?[A-Za-z0-9._@%+\-:[\]]+$/.test(host);
}

/** `ssh -o … host` options shared by every call: never prompt, one shared connection, notice a dead link. */
export function sshBaseArgs(controlDir: string): string[] {
  return [
    '-o', 'BatchMode=yes',
    '-o', 'ControlMaster=auto',
    // %C is a hash of the connection: short, so the socket path stays under macOS's ~104-byte limit.
    '-o', `ControlPath=${controlDir}/%C`,
    '-o', 'ControlPersist=10m',
    '-o', 'ServerAliveInterval=15',
  ];
}

/**
 * The ssh argv for one claude call. ssh joins everything after the host with spaces for the remote login
 * shell, so each claude arg is shell-quoted; `~` stays bare so that shell expands it.
 */
export function sshArgs(host: string, installId: string, args: string[], controlDir: string): string[] {
  return [...sshBaseArgs(controlDir), '--', sshDestination(host), '~/.lerna-remote/bin/lerna-claude', ...[installId, ...args].map(shellQuote)];
}

/**
 * The ssh argv for the helper's exec mode: `uv <args…>` or the lesson runner, in `dir` (absolute, or
 * `lessons/<lessonId>` under the install's folder). Quoted like sshArgs; `~` stays bare.
 */
export function sshExecArgs(host: string, installId: string, tool: 'uv' | 'runner', dir: string, args: string[], controlDir: string): string[] {
  return [...sshBaseArgs(controlDir), '--', sshDestination(host), '~/.lerna-remote/bin/lerna-claude', '--exec', ...[installId, tool, dir, ...args].map(shellQuote)];
}

/**
 * ~/.lerna/ssh: the ControlMaster sockets, private to the user. A socket path is limited to ~104 bytes on
 * macOS; `/%C` adds 41 and ssh's temporary `.XXXXXXXXXXXXXXXX` suffix 17 more, so a long LERNA_HOME falls back to /tmp/lerna-ssh-<uid> (checked to be ours).
 */
export function sshControlDir(home: string = lernaHome()): string {
  let dir = path.join(home, 'ssh');
  if (Buffer.byteLength(dir) + 58 > 100) dir = path.join('/tmp', `lerna-ssh-${process.getuid?.() ?? 'user'}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid())) throw new Error(`${dir} is not a private folder`);
  fs.chmodSync(dir, 0o700);
  return dir;
}

/**
 * Claude calls at once on one shared connection. sshd's default MaxSessions is 10 per connection: 6 for
 * Claude, 3 for code sessions, 1 for installs (src/lib/run/).
 */
export const SSH_MAX_CONCURRENT = 6;

export function sshTransport(host: string, installId: string): Transport {
  return {
    kind: 'ssh',
    maxConcurrent: SSH_MAX_CONCURRENT,
    spawn(args) {
      return spawn('ssh', sshArgs(host, installId, args, sshControlDir()), { cwd: lernaHome(), env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    },
  };
}
