import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HELPER_SCRIPT, HELPER_VERSION, ensureHelper, type RemoteRun } from '@/lib/claude/remote/helper';
import { RUNNER_SCRIPT, RUNNER_VERSION } from '@/lib/run/runnerScript';

/**
 * The remote helper, run locally (no ssh): HOME is a temp dir, `claude` and `uv` are fakes that print what
 * they got, and the login shell is a fake that puts them on PATH (so the lookup must go through `$SHELL -lc`).
 * The runner is installed in the fake HOME, as ensureHelper would.
 */
const SCRIPT = path.resolve(__dirname, '../../src/lib/claude/remote/lerna-claude.sh');

let home: string;
let helper: string;
let env: NodeJS.ProcessEnv;
const pids: number[] = [];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-rh-'));
  const bin = path.join(home, 'fakebin');
  fs.mkdirSync(bin);
  // Like an nvm/npm install: `#!/usr/bin/env fakenode`, and fakenode lives only next to claude.
  fs.writeFileSync(path.join(bin, 'fakenode'), '#!/bin/sh\nexec /bin/sh "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'claude'), [
    '#!/usr/bin/env fakenode',
    'if [ "$FAKE_MODE" = hang ]; then echo $$ > "$FAKE_PIDFILE"; exec sleep 60; fi',
    'if [ "$FAKE_MODE" = exit3 ]; then exit 3; fi',
    'for a in "$@"; do printf \'arg:[%s]\\n\' "$a"; done',
    'printf \'key:[%s]\\n\' "${ANTHROPIC_API_KEY-unset}"',
    'printf \'token:[%s]\\n\' "${ANTHROPIC_AUTH_TOKEN-unset}"',
    'printf \'cwd:[%s]\\n\' "$(pwd -P)"',
    'printf \'stdin:[\'; cat; printf \']\\n\'',
  ].join('\n') + '\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'uv'), [
    '#!/bin/sh',
    'if [ "$FAKE_UV_MODE" = hang ]; then echo $$ > "$FAKE_PIDFILE"; exec sleep 60; fi',
    'for a in "$@"; do printf \'arg:[%s]\\n\' "$a"; done',
    'printf \'key:[%s]\\n\' "${ANTHROPIC_API_KEY-unset}"',
    'printf \'cwd:[%s]\\n\' "$(pwd -P)"',
    'printf \'stdin:[\'; cat; printf \']\\n\'',
  ].join('\n') + '\n', { mode: 0o755 });
  fs.mkdirSync(path.join(home, '.lerna-remote/bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.lerna-remote/bin/lerna_runner.py'), RUNNER_SCRIPT);
  const shell = path.join(home, 'fakeshell');
  fs.writeFileSync(shell, `#!/bin/sh\n[ "$1" = -lc ] || exit 9\nPATH="${bin}:$PATH" exec /bin/sh -c "$2"\n`, { mode: 0o755 });
  helper = path.join(home, 'lerna-claude');
  fs.copyFileSync(SCRIPT, helper);
  fs.chmodSync(helper, 0o755);
  env = { HOME: home, SHELL: shell, PATH: '/usr/bin:/bin', ANTHROPIC_API_KEY: 'secret', ANTHROPIC_AUTH_TOKEN: 'secret2' } as unknown as NodeJS.ProcessEnv;
});

afterEach(() => {
  for (const p of pids.splice(0)) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return cond();
}

describe('lerna-claude (remote helper)', () => {
  it('HELPER_SCRIPT is the .sh file, and carries HELPER_VERSION', () => {
    expect(HELPER_SCRIPT).toBe(fs.readFileSync(SCRIPT, 'utf8'));
    expect(HELPER_SCRIPT).toContain(`HELPER_VERSION=${HELPER_VERSION}\n`);
    expect(HELPER_VERSION).toBe(2);
  });

  it('carries the RUNNER_VERSION of runnerScript.ts', () => {
    expect(HELPER_SCRIPT).toContain(`RUNNER_VERSION=${RUNNER_VERSION}\n`);
    expect(RUNNER_SCRIPT.endsWith(`# lerna-runner-end v${RUNNER_VERSION}\n`)).toBe(true);
  });

  it('ends with the end marker', () => {
    expect(HELPER_SCRIPT.endsWith(`# lerna-claude-end v${HELPER_VERSION}\n`)).toBe(true);
  });

  it('--version fails when the installed file is cut short (no end marker)', () => {
    fs.writeFileSync(helper, HELPER_SCRIPT.slice(0, HELPER_SCRIPT.indexOf('\nid=')) + '\n');
    const r = spawnSync(helper, ['--version'], { env, encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stdout.trim()).not.toBe(`lerna-claude ${HELPER_VERSION} runner ${RUNNER_VERSION}`);
  });

  it('--version prints the helper and runner versions', () => {
    const r = spawnSync(helper, ['--version'], { env, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`lerna-claude ${HELPER_VERSION} runner ${RUNNER_VERSION}\n`);
  });

  it('--version fails without a current runner file', () => {
    const runner = path.join(home, '.lerna-remote/bin/lerna_runner.py');
    fs.rmSync(runner);
    let r = spawnSync(helper, ['--version'], { env, encoding: 'utf8' });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('lerna-claude: incomplete install');
    fs.writeFileSync(runner, RUNNER_SCRIPT.replace(`# lerna-runner-end v${RUNNER_VERSION}\n`, '# lerna-runner-end v0\n'));
    r = spawnSync(helper, ['--version'], { env, encoding: 'utf8' });
    expect(r.status).toBe(3);
  });

  it('passes args and stdin through, unsets the API keys, runs in the install workspace', () => {
    const r = spawnSync(helper, ['inst-1', '-p', '--setting-sources', '', "it's two words"], { env, input: 'the prompt\nline 2', encoding: 'utf8' });
    expect(r.status).toBe(0);
    const lines = r.stdout.split('\n');
    expect(lines.filter((l) => l.startsWith('arg:'))).toEqual(['arg:[-p]', 'arg:[--setting-sources]', 'arg:[]', "arg:[it's two words]"]);
    expect(lines).toContain('key:[unset]');
    expect(lines).toContain('token:[unset]');
    const ws = fs.realpathSync(path.join(home, '.lerna-remote/inst-1/workspace'));
    expect(lines).toContain(`cwd:[${ws}]`);
    expect(r.stdout).toContain('stdin:[the prompt\nline 2]');
  });

  it("exits with claude's status", () => {
    const r = spawnSync(helper, ['inst-1', '-p'], { env: { ...env, FAKE_MODE: 'exit3' }, encoding: 'utf8' });
    expect(r.status).toBe(3);
  });

  it('exits 127 when claude is nowhere', () => {
    if (['/opt/homebrew/bin/claude', '/usr/local/bin/claude'].some((p) => fs.existsSync(p))) return;
    const r = spawnSync(helper, ['inst-1', '--version'], { env: { ...env, SHELL: '/usr/bin/false' }, encoding: 'utf8' });
    expect(r.status).toBe(127);
    expect(r.stderr).toMatch(/claude/);
  });

  it('rejects an install id that is not a plain name', () => {
    const r = spawnSync(helper, ['../x', '-p'], { env, encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(path.join(home, '.lerna-remote/x'))).toBe(false);
  });

  it("killing the helper's parent kills claude within 3 s", async () => {
    const pidfile = path.join(home, 'claude.pid');
    // A parent shell that doesn't exec the helper (the trailing `:`), as a remote login shell might not.
    const parent = spawn('/bin/sh', ['-c', '"$0" inst-1 -p; :', helper], { env: { ...env, FAKE_MODE: 'hang', FAKE_PIDFILE: pidfile }, stdio: ['pipe', 'pipe', 'pipe'] });
    pids.push(parent.pid!);
    expect(await until(() => fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').trim() !== '', 5000)).toBe(true);
    const claude = Number(fs.readFileSync(pidfile, 'utf8'));
    pids.push(claude);
    expect(alive(claude)).toBe(true);
    process.kill(parent.pid!, 'SIGKILL');
    expect(await until(() => !alive(claude), 3000)).toBe(true);
  });

  it('SIGTERM to the helper kills claude', async () => {
    const pidfile = path.join(home, 'claude.pid');
    const child = spawn(helper, ['inst-1', '-p'], { env: { ...env, FAKE_MODE: 'hang', FAKE_PIDFILE: pidfile }, stdio: ['pipe', 'pipe', 'pipe'] });
    pids.push(child.pid!);
    expect(await until(() => fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').trim() !== '', 5000)).toBe(true);
    const claude = Number(fs.readFileSync(pidfile, 'utf8'));
    pids.push(claude);
    child.kill('SIGTERM');
    expect(await until(() => !alive(claude), 3000)).toBe(true);
  });

  it('closing its stderr (the ssh channel went away, the parent sshd lives on) kills claude within 3 s', async () => {
    const pidfile = path.join(home, 'claude.pid');
    const child = spawn(helper, ['inst-1', '-p'], { env: { ...env, FAKE_MODE: 'hang', FAKE_PIDFILE: pidfile }, stdio: ['pipe', 'pipe', 'pipe'] });
    pids.push(child.pid!);
    expect(await until(() => fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').trim() !== '', 5000)).toBe(true);
    const claude = Number(fs.readFileSync(pidfile, 'utf8'));
    pids.push(claude);
    child.stdout.destroy();
    child.stderr.destroy();
    expect(await until(() => !alive(claude), 3000)).toBe(true);
    expect(await until(() => child.exitCode !== null || child.signalCode !== null, 3000)).toBe(true);
  });

  it('--exec uv runs uv in lessons/<id> and passes args and stdin', () => {
    const r = spawnSync(helper, ['--exec', 'inst-1', 'uv', 'lessons/L1', 'add', "it's", ''], { env, input: 'in\nput', encoding: 'utf8' });
    expect(r.status).toBe(0);
    const lines = r.stdout.split('\n');
    expect(lines.filter((l) => l.startsWith('arg:'))).toEqual(['arg:[add]', "arg:[it's]", 'arg:[]']);
    expect(lines).toContain('key:[unset]');
    const cwd = lines.find((l) => l.startsWith('cwd:'))!;
    expect(cwd.endsWith('.lerna-remote/inst-1/lessons/L1]')).toBe(true);
    expect(cwd).toBe(`cwd:[${fs.realpathSync(path.join(home, '.lerna-remote/inst-1/lessons/L1'))}]`);
    expect(r.stdout).toContain('stdin:[in\nput]');
  });

  it('--exec uv runs in an absolute folder without creating it', () => {
    const abs = path.join(home, 'proj');
    let r = spawnSync(helper, ['--exec', 'inst-1', 'uv', abs, 'sync'], { env, encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(abs)).toBe(false);
    fs.mkdirSync(abs);
    r = spawnSync(helper, ['--exec', 'inst-1', 'uv', abs, 'sync'], { env, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`cwd:[${fs.realpathSync(abs)}]`);
  });

  it('--exec uv exits 127 when uv is nowhere', () => {
    if (['/opt/homebrew/bin/uv', '/usr/local/bin/uv'].some((p) => fs.existsSync(p))) return;
    const r = spawnSync(helper, ['--exec', 'inst-1', 'uv', 'lessons/L1', '--version'], { env: { ...env, SHELL: '/usr/bin/false' }, encoding: 'utf8' });
    expect(r.status).toBe(127);
    expect(r.stderr).toContain('lerna-claude: uv not found on this server');
  });

  it('--exec rejects an unknown tool and a bad lessons/ name', () => {
    const bad: string[][] = [
      ['--exec', 'inst-1', 'claude', 'lessons/L1'],
      ['--exec', 'inst-1', 'sh', 'lessons/L1', '-c', 'echo hi'],
      ['--exec', 'inst-1', 'uv', 'lessons/../x'],
      ['--exec', 'inst-1', 'uv', 'lessons/a/b'],
      ['--exec', 'inst-1', 'uv', 'lessons/'],
      ['--exec', 'inst-1', 'uv', 'lessons/a b'],
      ['--exec', 'inst-1', 'uv', 'relative/dir'],
      ['--exec', 'inst-1', 'uv', ''],
      ['--exec', 'inst-1', 'uv'],
      ['--exec', 'inst-1', 'runner', 'lessons/L1', 'not/absolute'],
      ['--exec', 'inst-1', 'runner', 'lessons/L1'],
      ['--exec', '../x', 'uv', 'lessons/L1'],
    ];
    for (const args of bad) {
      const r = spawnSync(helper, args, { env, encoding: 'utf8' });
      expect({ args, status: r.status }).toEqual({ args, status: 2 });
    }
    expect(fs.existsSync(path.join(home, '.lerna-remote/inst-1/lessons'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.lerna-remote/x'))).toBe(false);
  });

  it('--exec runner starts the venv python with the runner, in cwd', () => {
    const envDir = path.join(home, 'envs/e1');
    fs.mkdirSync(path.join(envDir, '.venv/bin'), { recursive: true });
    fs.writeFileSync(path.join(envDir, '.venv/bin/python'), [
      '#!/bin/sh',
      'printf \'one:[%s]\\n\' "$1"',
      'printf \'two:[%s]\\n\' "$2"',
      'printf \'mpl:[%s]\\n\' "$MPLBACKEND"',
      'printf \'key:[%s]\\n\' "${ANTHROPIC_API_KEY-unset}"',
      'printf \'cwd:[%s]\\n\' "$(pwd -P)"',
      'printf \'stdin:[\'; cat; printf \']\\n\'',
    ].join('\n') + '\n', { mode: 0o755 });
    const r = spawnSync(helper, ['--exec', 'inst-1', 'runner', 'lessons/L1', envDir], { env, input: '{"op":"x"}\n', encoding: 'utf8' });
    expect(r.status).toBe(0);
    const lines = r.stdout.split('\n');
    expect(lines).toContain('one:[-u]');
    const two = lines.find((l) => l.startsWith('two:'))!;
    expect(two.endsWith('bin/lerna_runner.py]')).toBe(true);
    expect(two).toBe(`two:[${path.join(home, '.lerna-remote/bin/lerna_runner.py')}]`);
    expect(lines).toContain('mpl:[Agg]');
    expect(lines).toContain('key:[unset]');
    expect(lines).toContain(`cwd:[${fs.realpathSync(path.join(home, '.lerna-remote/inst-1/lessons/L1'))}]`);
    expect(r.stdout).toContain('stdin:[{"op":"x"}\n]');
  });

  it('--exec runner takes a lessons/<id> env dir too, and exits 127 when it has no .venv', () => {
    const r = spawnSync(helper, ['--exec', 'inst-1', 'runner', 'lessons/L1', 'lessons/L1'], { env, encoding: 'utf8' });
    expect(r.status).toBe(127);
    expect(r.stderr).toContain(`lerna-claude: no environment at ${path.join(home, '.lerna-remote/inst-1/lessons/L1')}`);
  });

  it('closing stderr kills an --exec child within 3 s', async () => {
    const pidfile = path.join(home, 'uv.pid');
    const child = spawn(helper, ['--exec', 'inst-1', 'uv', 'lessons/L1', 'add', 'torch'], { env: { ...env, FAKE_UV_MODE: 'hang', FAKE_PIDFILE: pidfile }, stdio: ['pipe', 'pipe', 'pipe'] });
    pids.push(child.pid!);
    expect(await until(() => fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').trim() !== '', 5000)).toBe(true);
    const uv = Number(fs.readFileSync(pidfile, 'utf8'));
    pids.push(uv);
    child.stdout.destroy();
    child.stderr.destroy();
    expect(await until(() => !alive(uv), 3000)).toBe(true);
    expect(await until(() => child.exitCode !== null || child.signalCode !== null, 3000)).toBe(true);
  });

  it('SIGTERM to an --exec helper kills its child', async () => {
    const pidfile = path.join(home, 'uv.pid');
    const child = spawn(helper, ['--exec', 'inst-1', 'uv', 'lessons/L1'], { env: { ...env, FAKE_UV_MODE: 'hang', FAKE_PIDFILE: pidfile }, stdio: ['pipe', 'pipe', 'pipe'] });
    pids.push(child.pid!);
    expect(await until(() => fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').trim() !== '', 5000)).toBe(true);
    const uv = Number(fs.readFileSync(pidfile, 'utf8'));
    pids.push(uv);
    child.kill('SIGTERM');
    expect(await until(() => !alive(uv), 3000)).toBe(true);
  });
});

describe('ensureHelper', () => {
  /** The remote side, locally: the command string runs under /bin/sh -c with HOME = the temp dir. */
  const localRun = (calls: string[]): RemoteRun => async (_host, command, stdin) => {
    calls.push(command);
    const r = spawnSync('/bin/sh', ['-c', command], { env: { HOME: home, PATH: '/usr/bin:/bin' } as Record<string, string> as NodeJS.ProcessEnv, input: stdin ?? '', encoding: 'utf8' });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const installed = () => path.join(home, '.lerna-remote/bin/lerna-claude');
  const runnerFile = () => path.join(home, '.lerna-remote/bin/lerna_runner.py');
  // The suite's beforeEach pre-installs a runner; these tests start from an empty host.
  beforeEach(() => { fs.rmSync(path.join(home, '.lerna-remote'), { recursive: true, force: true }); });

  it('ensureHelper installs the runner before the helper', async () => {
    const calls: string[] = [];
    await ensureHelper('box', localRun(calls));
    expect(fs.readFileSync(runnerFile(), 'utf8')).toBe(RUNNER_SCRIPT);
    const runnerMv = calls.findIndex((c) => /mv -f \S+ ~\/\.lerna-remote\/bin\/lerna_runner\.py/.test(c));
    const helperMv = calls.findIndex((c) => /mv -f \S+ ~\/\.lerna-remote\/bin\/lerna-claude(\s|$)/.test(c));
    expect(runnerMv).toBeGreaterThanOrEqual(0);
    expect(helperMv).toBeGreaterThan(runnerMv);
  });

  it('reinstalls when the remote reports another runner version with the same helper version', async () => {
    for (const report of [`lerna-claude ${HELPER_VERSION} runner ${RUNNER_VERSION + 1}`, `lerna-claude ${HELPER_VERSION}`]) {
      fs.rmSync(path.join(home, '.lerna-remote'), { recursive: true, force: true });
      fs.mkdirSync(path.dirname(installed()), { recursive: true });
      fs.writeFileSync(installed(), `#!/bin/sh\necho '${report}'\n`, { mode: 0o755 });
      const calls: string[] = [];
      await ensureHelper('box', localRun(calls));
      expect(fs.readFileSync(installed(), 'utf8')).toBe(HELPER_SCRIPT);
      expect(fs.readFileSync(runnerFile(), 'utf8')).toBe(RUNNER_SCRIPT);
      expect(calls.length).toBeGreaterThan(1);
    }
  });

  it('reinstalls when the runner is missing behind a current helper', async () => {
    await ensureHelper('box', localRun([]));
    fs.rmSync(runnerFile());
    await ensureHelper('box', localRun([]));
    expect(fs.readFileSync(runnerFile(), 'utf8')).toBe(RUNNER_SCRIPT);
  });

  it('installs the helper when missing, then leaves a current one alone', async () => {
    const calls: string[] = [];
    await ensureHelper('box', localRun(calls));
    expect(fs.readFileSync(installed(), 'utf8')).toBe(HELPER_SCRIPT);
    expect(fs.statSync(installed()).mode & 0o111).not.toBe(0);
    const n = calls.length;
    await ensureHelper('box', localRun(calls));
    expect(calls.length - n).toBe(1); // just the version check
  });

  it('replaces an outdated helper', async () => {
    fs.mkdirSync(path.dirname(installed()), { recursive: true });
    fs.writeFileSync(installed(), '#!/bin/sh\necho lerna-claude 0\n', { mode: 0o755 });
    await ensureHelper('box', localRun([]));
    expect(fs.readFileSync(installed(), 'utf8')).toBe(HELPER_SCRIPT);
  });

  it('a send cut short (connection dropped mid-install) installs nothing', async () => {
    const calls: string[] = [];
    const base = localRun(calls);
    const cut: RemoteRun = (host, command, stdin, t) => base(host, command, stdin ? stdin.slice(0, stdin.length / 2) : stdin, t);
    await expect(ensureHelper('box', cut)).rejects.toThrow();
    expect(fs.existsSync(installed())).toBe(false);
    expect(fs.existsSync(runnerFile())).toBe(false);
  });

  it('replaces a truncated helper left by an older install', async () => {
    fs.mkdirSync(path.dirname(installed()), { recursive: true });
    fs.writeFileSync(installed(), HELPER_SCRIPT.slice(0, HELPER_SCRIPT.indexOf('\nid=')) + '\n', { mode: 0o755 });
    await ensureHelper('box', localRun([]));
    expect(fs.readFileSync(installed(), 'utf8')).toBe(HELPER_SCRIPT);
  });

  it('fails with the remote error when it cannot install', async () => {
    const run: RemoteRun = async () => ({ code: 1, stdout: '', stderr: 'mkdir: Permission denied' });
    await expect(ensureHelper('box', run)).rejects.toThrow(/Permission denied/);
  });
});
