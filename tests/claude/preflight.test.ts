import { describe, it, expect } from 'vitest';
import { preflight, preflightSsh, FIX_INSTALL, FIX_LOGIN, FIX_SSH_KEY, FIX_INSTALL_REMOTE, FIX_LOGIN_REMOTE, type Exec } from '@/lib/claude/preflight';
import type { RemoteRun } from '@/lib/claude/remote/helper';

type Reply = { code: number | null; stdout?: string; stderr?: string } | { errno: string };
/** A fake exec keyed by the first argument (`--version`, `auth`, `-p`). */
function fakeExec(replies: Record<string, Reply>) {
  const calls: string[][] = [];
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args]);
    const r = replies[args[0]];
    if (!r) throw new Error(`unexpected call ${args.join(' ')}`);
    if ('errno' in r) throw Object.assign(new Error(`spawn ${file} ${r.errno}`), { code: r.errno });
    return { code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  return { exec, calls };
}

const VERSION = { code: 0, stdout: '2.1.345 (Claude Code)\n' };

describe('preflight', () => {
  it('maps ENOENT to "Install Claude Code"', async () => {
    const { exec } = fakeExec({ '--version': { errno: 'ENOENT' } });
    expect(await preflight('/usr/local/bin/claude', exec)).toEqual({ ok: false, path: null, version: null, loggedIn: null, fix: FIX_INSTALL });
    expect(FIX_INSTALL).toBe('Install Claude Code');
  });

  it('says "Install Claude Code" when no binary was found', async () => {
    const { exec, calls } = fakeExec({});
    expect(await preflight(null, exec)).toMatchObject({ ok: false, path: null, fix: FIX_INSTALL });
    expect(calls).toEqual([]);
  });

  it('maps a logged-out auth status to the login fix', async () => {
    const { exec } = fakeExec({ '--version': VERSION, auth: { code: 1, stdout: '{"loggedIn": false, "authMethod": "none"}' } });
    expect(await preflight('/bin/claude', exec)).toEqual({ ok: false, path: '/bin/claude', version: '2.1.345 (Claude Code)', loggedIn: false, fix: FIX_LOGIN });
    expect(FIX_LOGIN).toBe('Run `claude` in a terminal and log in');
  });

  it('a good run gives ok, and uses `auth status --json` (no model call)', async () => {
    const { exec, calls } = fakeExec({ '--version': VERSION, auth: { code: 0, stdout: '{"loggedIn": true, "authMethod": "claude.ai"}' } });
    expect(await preflight('/bin/claude', exec)).toEqual({ ok: true, path: '/bin/claude', version: '2.1.345 (Claude Code)', loggedIn: true, fix: null });
    expect(calls).toEqual([['/bin/claude', '--version'], ['/bin/claude', 'auth', 'status', '--json']]);
  });

  it('reads past banner lines a login rc prints (last line for --version, the JSON for auth status)', async () => {
    const { exec, calls } = fakeExec({
      '--version': { code: 0, stdout: 'Welcome to box!\n2.1.345 (Claude Code)\n' },
      auth: { code: 0, stdout: 'Welcome to box!\n{\n  "loggedIn": true,\n  "authMethod": "claude.ai"\n}\n' },
    });
    expect(await preflight('/bin/claude', exec)).toMatchObject({ ok: true, version: '2.1.345 (Claude Code)', loggedIn: true });
    expect(calls.some((c) => c[1] === '-p')).toBe(false);
  });

  describe('without `auth status` (older Claude Code): the haiku ping', () => {
    const noAuth = { code: 1, stderr: "error: unknown command 'auth'" };
    it('an auth error means logged out', async () => {
      const { exec, calls } = fakeExec({ '--version': VERSION, auth: noAuth, '-p': { code: 1, stderr: 'Invalid API key · Please run /login' } });
      expect(await preflight('/bin/claude', exec)).toMatchObject({ ok: false, loggedIn: false, fix: FIX_LOGIN });
      const ping = calls.find((c) => c[1] === '-p')!;
      expect(ping).toEqual(expect.arrayContaining(['--model', 'haiku', '--tools', '']));
    });
    it('a successful ping means logged in', async () => {
      const { exec } = fakeExec({ '--version': VERSION, auth: noAuth, '-p': { code: 0, stdout: '{"result":"ok"}' } });
      expect(await preflight('/bin/claude', exec)).toMatchObject({ ok: true, loggedIn: true, fix: null });
    });
    it('another failure is not ok, login unknown, with a readable fix', async () => {
      const { exec } = fakeExec({ '--version': VERSION, auth: noAuth, '-p': { code: 1, stderr: 'kaboom' } });
      const r = await preflight('/bin/claude', exec);
      expect(r).toMatchObject({ ok: false, loggedIn: null });
      expect(r.fix).toMatch(/kaboom/);
    });
  });

  it('a failing `--version` is not ok', async () => {
    const { exec } = fakeExec({ '--version': { code: 1, stderr: 'segfault' } });
    const r = await preflight('/bin/claude', exec);
    expect(r).toMatchObject({ ok: false, path: '/bin/claude', version: null, loggedIn: null });
    expect(r.fix).toMatch(/segfault/);
  });
});

describe('preflightSsh', () => {
  type R = { code: number | null; stdout?: string; stderr?: string };
  /** A fake remote: `true` is the reachability check; helper calls are keyed by their first claude arg. */
  function fakeRemote(o: { reach?: R; helper?: Error | null; version?: R; auth?: R; ping?: R }) {
    const calls: string[] = [];
    const run: RemoteRun = async (host, command) => {
      calls.push(command);
      expect(host).toBe('box');
      const r: R | undefined = command === 'true' ? o.reach ?? { code: 0 }
        : command.includes("'--version'") ? o.version ?? VERSION
        : command.includes("'auth'") ? o.auth ?? { code: 0, stdout: '{"loggedIn": true}' }
        : command.includes("'-p'") ? o.ping
        : undefined;
      if (!r) throw new Error(`unexpected ${command}`);
      return { code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    };
    const ensure = async () => { if (o.helper) throw o.helper; };
    return { deps: { run, ensure }, calls };
  }

  it('all good: ok, through the helper with this install id', async () => {
    const { deps, calls } = fakeRemote({});
    const r = await preflightSsh('box', 'inst-9', deps);
    expect(r).toMatchObject({ ok: true, transport: 'ssh', host: 'box', reachable: true, helper: true, version: '2.1.345 (Claude Code)', loggedIn: true, fix: null });
    expect(calls).toContain("~/.lerna-remote/bin/lerna-claude 'inst-9' '--version'");
    expect(calls).toContain("~/.lerna-remote/bin/lerna-claude 'inst-9' 'auth' 'status' '--json'");
  });

  it('a host that wants a password (BatchMode) says to add the SSH key', async () => {
    const { deps } = fakeRemote({ reach: { code: 255, stderr: 'wu@box: Permission denied (publickey,password).' } });
    expect(await preflightSsh('box', 'i', deps)).toMatchObject({ ok: false, reachable: false, helper: null, fix: FIX_SSH_KEY });
    expect(FIX_SSH_KEY).toBe('Add your SSH key to the server');
  });

  it('an unknown host key says to connect once in a terminal', async () => {
    const { deps } = fakeRemote({ reach: { code: 255, stderr: 'Host key verification failed.' } });
    const r = await preflightSsh('box', 'i', deps);
    expect(r).toMatchObject({ ok: false, reachable: false });
    expect(r.fix).toMatch(/ssh box/);
  });

  it('a host that cannot be reached says so', async () => {
    const { deps } = fakeRemote({ reach: { code: 255, stderr: 'ssh: Could not resolve hostname box: nodename nor servname provided' } });
    const r = await preflightSsh('box', 'i', deps);
    expect(r).toMatchObject({ ok: false, reachable: false });
    expect(r.fix).toMatch(/Could not resolve hostname/);
  });

  it('a helper that cannot be installed has its own fix', async () => {
    const { deps } = fakeRemote({ helper: new Error('disk full') });
    const r = await preflightSsh('box', 'i', deps);
    expect(r).toMatchObject({ ok: false, reachable: true, helper: false });
    expect(r.fix).toMatch(/helper.*disk full/);
  });

  it('no claude on the server (helper exits 127)', async () => {
    const { deps } = fakeRemote({ version: { code: 127, stderr: 'lerna-claude: claude not found' } });
    expect(await preflightSsh('box', 'i', deps)).toMatchObject({ ok: false, helper: true, version: null, fix: FIX_INSTALL_REMOTE });
    expect(FIX_INSTALL_REMOTE).toBe('Install Claude Code on the server');
  });

  it('logged out on the server', async () => {
    const { deps } = fakeRemote({ auth: { code: 1, stdout: '{"loggedIn": false}' } });
    expect(await preflightSsh('box', 'i', deps)).toMatchObject({ ok: false, version: '2.1.345 (Claude Code)', loggedIn: false, fix: FIX_LOGIN_REMOTE });
    expect(FIX_LOGIN_REMOTE).toBe('Log in to Claude Code on the server');
  });
});
