import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkUv, killUvChildren, liveUvChildren, localMachine, machineFor, resetPrepared, sshMachine, uvResolver } from '@/lib/run/machine';
import { RUNNER_SCRIPT } from '@/lib/run/runnerScript';

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-machine-')); resetPrepared(); });
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const script = (name: string, body: string) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return p;
};
const collect = (c: import('node:child_process').ChildProcessWithoutNullStreams) =>
  new Promise<{ out: string; code: number | null }>((res) => {
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', (code) => res({ out, code }));
  });

describe('localMachine', () => {
  it('local uv runs in the lesson dir and creates it', async () => {
    const uvBin = script('uv', 'echo "$PWD|$*"');
    const m = localMachine(path.join(tmp, 'home'), { uvBin });
    const { out, code } = await collect(m.uv({ lesson: 'abc' }, ['add', 'numpy']));
    expect(code).toBe(0);
    const dir = fs.realpathSync(path.join(tmp, 'home', 'lessons', 'abc'));
    expect(out.trim()).toBe(`${dir}|add numpy`);
  });

  it('a running uv child is killed by the shutdown task, and forgotten when it ends', async () => {
    const tasks = (globalThis as unknown as { __lernaShutdown: { tasks: Set<() => void> } }).__lernaShutdown.tasks;
    expect(tasks.has(killUvChildren)).toBe(true);
    const m = localMachine(path.join(tmp, 'home'), { uvBin: script('uv', 'exec sleep 30') });
    const before = liveUvChildren();
    const c = m.uv({ lesson: 'abc' }, ['add', 'numpy']);
    expect(liveUvChildren()).toBe(before + 1);
    const ended = new Promise<NodeJS.Signals | null>((r) => c.on('close', (_code, sig) => r(sig)));
    killUvChildren();
    expect(await ended).toBe('SIGKILL');
    expect(liveUvChildren()).toBe(before);
  });

  it('local runner writes the runner file once and starts the venv python', async () => {
    const home = path.join(tmp, 'home');
    const env = path.join(tmp, 'env');
    fs.mkdirSync(path.join(env, '.venv/bin'), { recursive: true });
    fs.writeFileSync(path.join(env, '.venv/bin/python'), '#!/bin/sh\necho "$MPLBACKEND $*"\n', { mode: 0o755 });
    const m = localMachine(home);
    await m.prepare();
    const file = path.join(home, 'runner', 'lerna_runner.py');
    expect(fs.readFileSync(file, 'utf8')).toBe(RUNNER_SCRIPT);
    const mtime = fs.statSync(file).mtimeMs;
    const { out } = await collect(m.runner({ abs: env }, { abs: tmp }));
    expect(out.trim()).toBe(`Agg -u ${file}`);
    expect(fs.statSync(file).mtimeMs).toBe(mtime);
    fs.writeFileSync(file, 'stale\n# lerna-runner-end v0\n');
    await m.prepare();
    expect(fs.readFileSync(file, 'utf8')).toBe(RUNNER_SCRIPT);
  });

  it('remove refuses names Lerna does not own', async () => {
    const dir = path.join(tmp, 'proj');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.venv'));
    const m = localMachine(tmp);
    await expect(m.remove({ abs: dir }, ['.venv', 'src'])).rejects.toThrow(/refusing/);
    expect(fs.existsSync(path.join(dir, 'src'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.venv'))).toBe(true);
    expect(await m.exists({ abs: dir }, '.venv')).toBe(true);
    await m.remove({ abs: dir }, ['.venv']);
    expect(await m.exists({ abs: dir }, '.venv')).toBe(false);
  });

  it('checkUv reports the version, or the fix with the one-line install', async () => {
    const ok = await checkUv(localMachine(tmp, { uvBin: script('uv', 'echo "uv 0.5.1 (abc 2024)"') }));
    expect(ok).toEqual({ ok: true, version: '0.5.1', fix: null });
    const missing = await checkUv(localMachine(tmp, { uvBin: path.join(tmp, 'nope') }));
    expect(missing).toEqual({ ok: false, version: null, fix: 'Install uv on this computer: curl -LsSf https://astral.sh/uv/install.sh | sh' });
  });
});

describe('sshMachine', () => {
  it('prepare memoizes and retries after a failure', async () => {
    const ensure = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
    const m = sshMachine('h1', 'i1', { ensure });
    await expect(m.prepare()).rejects.toThrow('down');
    await m.prepare();
    await m.prepare();
    expect(ensure).toHaveBeenCalledTimes(2);
  });

  it('exists and remove quote every part and keep ~ bare', async () => {
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
    const m = sshMachine('h', "i'd", { run });
    expect(await m.exists({ lesson: 'L1' }, 'pyproject.toml')).toBe(true);
    expect(run.mock.calls[0][1]).toBe(`test -e ~/.lerna-remote/'i'\\''d'/lessons/'L1'/'pyproject.toml'`);
    await m.remove({ abs: "/a b/it's" }, ['.venv', 'uv.lock']);
    expect(run.mock.calls[1][1]).toBe(`rm -rf -- '/a b/it'\\''s/.venv' '/a b/it'\\''s/uv.lock'`);
    await expect(m.remove({ abs: '/x' }, ['src'])).rejects.toThrow(/refusing/);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('ssh exists: 1 is absent, an ssh failure or timeout throws', async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ code: 1, stdout: '', stderr: '' })
      .mockResolvedValueOnce({ code: 255, stdout: '', stderr: 'channel 3: open failed: connect failed\nmore' })
      .mockResolvedValueOnce({ code: null, stdout: '', stderr: '\nTimed out after 20 s' });
    const m = sshMachine('h', 'i', { run });
    expect(await m.exists({ abs: '/p' }, 'pyproject.toml')).toBe(false);
    await expect(m.exists({ abs: '/p' }, 'pyproject.toml')).rejects.toThrow(/channel 3: open failed: connect failed$/);
    await expect(m.exists({ abs: '/p' }, 'pyproject.toml')).rejects.toThrow(/Timed out after 20 s/);
  });

  it('checkUv over ssh maps a failed prepare to a message', async () => {
    const c = await checkUv(sshMachine('h2', 'i', { ensure: () => Promise.reject(new Error('no route')) }));
    expect(c.ok).toBe(false);
    expect(c.fix).toContain('no route');
  });
});

describe('machineFor', () => {
  it('machineFor follows claude_transport', () => {
    const s = (o: Record<string, string>) => (k: string) => o[k] ?? null;
    expect(machineFor(s({})).key).toBe('local');
    expect(machineFor(s({ claude_transport: 'ssh', ssh_host: 'h', install_id: 'x' })).key).toBe('ssh:h');
    expect(machineFor(s({ claude_transport: 'ssh', ssh_host: 'h' })).key).toBe('local');
  });
});

describe('fix round 1', () => {
  it('uv lookup keeps a found path but not a miss', () => {
    let at: string | null = null;
    const get = uvResolver(() => at);
    expect(get()).toBeNull();
    at = '/x/uv';
    expect(get()).toBe('/x/uv');
    at = null;
    expect(get()).toBe('/x/uv');
  });

  it('rejects lesson ids that could leave the lessons folder', async () => {
    const m = localMachine(tmp, { uvBin: '/bin/true' });
    for (const id of ['..', '../x', 'a/b', '']) {
      expect(() => m.uv({ lesson: id }, [])).toThrow(/lesson id/);
      expect(() => m.show({ lesson: id })).toThrow(/lesson id/);
    }
    const s = sshMachine('h', 'i', { run: vi.fn() });
    expect(() => s.uv({ lesson: '../x' }, [])).toThrow(/lesson id/);
    await expect(s.exists({ lesson: 'a/b' }, 'f')).rejects.toThrow(/lesson id/);
    expect(m.show({ lesson: 'ok-1_' })).toContain('ok-1_');
  });

  it('an ssh spawn ENOENT is not reported as a missing uv', async () => {
    const oldPath = process.env.PATH, oldHome = process.env.LERNA_HOME;
    process.env.LERNA_HOME = tmp;
    process.env.PATH = path.join(tmp, 'empty');
    try {
      const c = await checkUv(sshMachine('h3', 'i', { ensure: async () => {} }));
      expect(c.ok).toBe(false);
      expect(c.fix).not.toContain('Install uv');
      expect(c.fix).toContain('ENOENT');
    } finally {
      process.env.PATH = oldPath;
      if (oldHome === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = oldHome;
    }
  });
});
