import { execFile } from 'node:child_process';
import os from 'node:os';
import { childEnv } from './runner';
import { classifyError } from './stream';
import { shellQuote } from './transport';
import { HELPER_PATH, ensureHelper, sshRun, type RemoteRun } from './remote/helper';

/**
 * Checks that `claude` runs and is logged in. The login check is `claude auth status --json` (Claude Code
 * 2.1.x: prints `{"loggedIn": bool, ...}`, exit 1 when logged out, no model call).
 * Older versions without `auth status` fall back to a tiny `haiku` ping. Only `loggedIn` is read: the
 * account details in that output are never logged or returned.
 */
export type Preflight = {
  ok: boolean; path: string | null; version: string | null; loggedIn: boolean | null; fix: string | null;
  /** Only for the SSH option: the host, whether it answered without a prompt, whether the helper is current. */
  transport?: 'ssh'; host?: string; reachable?: boolean; helper?: boolean | null;
};

/** Runs a program; resolves with its exit code and output, rejects (with `code` = ENOENT, …) if it can't start. */
export type Exec = (file: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export const FIX_INSTALL = 'Install Claude Code';
export const FIX_LOGIN = 'Run `claude` in a terminal and log in';
export const FIX_SSH_KEY = 'Add your SSH key to the server';
export const FIX_INSTALL_REMOTE = 'Install Claude Code on the server';
export const FIX_LOGIN_REMOTE = 'Log in to Claude Code on the server';

type Fixes = { install: string; login: string; where: string };
const LOCAL: Fixes = { install: FIX_INSTALL, login: FIX_LOGIN, where: 'Run `claude` in a terminal and check it works.' };
const REMOTE: Fixes = { install: FIX_INSTALL_REMOTE, login: FIX_LOGIN_REMOTE, where: 'Run `claude` on the server and check it works.' };

const firstLine = (s: string) => s.trim().split('\n')[0]?.slice(0, 300) ?? '';
const lastLine = (s: string) => s.trim().split('\n').at(-1)?.trim().slice(0, 300) ?? '';

/** The JSON object in `out`, skipping banner lines before it (it may span lines). */
function parseJsonAfterBanner(out: string): unknown {
  const lines = out.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith('{')) continue;
    try { return JSON.parse(lines.slice(i).join('\n')); } catch { /* not this one */ }
  }
  return null;
}

export async function preflight(bin: string | null, exec: Exec, fixes: Fixes = LOCAL): Promise<Preflight> {
  const fail = (o: Partial<Preflight> & { fix: string }): Preflight => ({ ok: false, path: bin, version: null, loggedIn: null, ...o });
  if (!bin) return fail({ path: null, fix: fixes.install });

  let version: string;
  try {
    const r = await exec(bin, ['--version'], 15_000);
    if (r.code === 127) return fail({ path: null, fix: fixes.install }); // the remote helper: no claude there
    if (r.code !== 0) return fail({ fix: `\`claude --version\` failed: ${firstLine(r.stderr || r.stdout) || `exit ${r.code}`}. Reinstall Claude Code.` });
    version = lastLine(r.stdout); // a remote login rc may print a banner first
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EACCES') return fail({ path: null, fix: fixes.install });
    return fail({ fix: `\`claude --version\` failed: ${(e as Error).message}. Reinstall Claude Code.` });
  }

  const loggedIn = await authStatus(bin, exec);
  if (loggedIn === true) return { ok: true, path: bin, version, loggedIn: true, fix: null };
  if (loggedIn === false) return fail({ version, loggedIn: false, fix: fixes.login });

  // No usable `auth status`: one tiny model call, no tools, no settings.
  let msg: string;
  try {
    const r = await exec(bin, ['-p', 'Reply with: ok', '--model', 'haiku', '--tools', '', '--output-format', 'json', '--strict-mcp-config', '--setting-sources', ''], 60_000);
    if (r.code === 0) return { ok: true, path: bin, version, loggedIn: true, fix: null };
    msg = `${r.stderr}\n${r.stdout}`.trim();
  } catch (e) {
    msg = (e as Error).message;
  }
  if (classifyError(msg) === 'logged_out') return fail({ version, loggedIn: false, fix: fixes.login });
  return fail({ version, fix: `Couldn't check the Claude Code login: ${firstLine(msg) || 'no output'}. ${fixes.where}` });
}

/** true/false from `claude auth status --json`, or null when that command isn't there or says nothing usable. */
async function authStatus(bin: string, exec: Exec): Promise<boolean | null> {
  try {
    const r = await exec(bin, ['auth', 'status', '--json'], 15_000);
    const j = parseJsonAfterBanner(r.stdout) as { loggedIn?: unknown } | null;
    return typeof j?.loggedIn === 'boolean' ? j.loggedIn : null;
  } catch {
    return null;
  }
}

/** The real Exec: no shell, the runner's environment (no API keys), an empty cwd so no project settings load. */
export const nodeExec: Exec = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = execFile(/*turbopackIgnore: true*/ file, args, { env: childEnv(), cwd: os.tmpdir(), timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err && typeof (err as NodeJS.ErrnoException).code === 'string') return reject(err); // could not start
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : null) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(); // `claude -p` would otherwise wait for more prompt on an open stdin
  });

export type SshDeps = { run: RemoteRun; ensure: (host: string) => Promise<void> };

/**
 * The SSH option's checks, in order, each with its own fix: the host answers without a prompt (BatchMode),
 * the helper is current (installed if not), `claude --version` runs there, and Claude Code there is logged in.
 * The last two are `preflight` itself, run through the helper.
 */
export async function preflightSsh(host: string, installId: string, deps: SshDeps = { run: sshRun, ensure: (h) => ensureHelper(h) }): Promise<Preflight> {
  const base = { transport: 'ssh' as const, host, path: host, version: null, loggedIn: null };
  let reach: { code: number | null; stdout: string; stderr: string };
  try {
    reach = await deps.run(host, 'true');
  } catch (e) {
    return { ...base, ok: false, reachable: false, helper: null, fix: `Couldn't run ssh: ${(e as Error).message}` };
  }
  if (reach.code !== 0) return { ...base, ok: false, reachable: false, helper: null, fix: sshFix(host, reach.stderr) };

  try {
    await deps.ensure(host);
  } catch (e) {
    return { ...base, ok: false, reachable: true, helper: false, fix: `Couldn't install Lerna's helper on the server: ${firstLine((e as Error).message)}` };
  }

  const exec: Exec = (_file, args, timeoutMs) => deps.run(host, [HELPER_PATH, ...[installId, ...args].map(shellQuote)].join(' '), '', timeoutMs);
  const r = await preflight('claude', exec, REMOTE);
  return { ...r, ...base, ok: r.ok, version: r.version, loggedIn: r.loggedIn, fix: r.fix, reachable: true, helper: true };
}

/** A failed `ssh host true`, in words. Lerna never prompts, so a password or passphrase prompt is a key problem. */
function sshFix(host: string, stderr: string): string {
  const e = stderr.trim();
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(e))
    return `The server's host key isn't trusted yet. Run \`ssh ${host}\` once in a terminal and accept it.`;
  if (/Permission denied|passphrase|Too many authentication failures|no such identity/i.test(e) || !e) return FIX_SSH_KEY;
  return `Can't reach ${host}: ${firstLine(e)}. Check the host name and that the server is on.`;
}
