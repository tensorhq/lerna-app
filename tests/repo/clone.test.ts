import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cloneRepo } from '@/lib/repo/clone';
import { localHost, sshHost, type RepoHost } from '@/lib/repo/host';
import { RepoError } from '@/lib/repo/meta';

const SHA = 'b'.repeat(40);
type Call = { argv: string[]; env?: Record<string, string>; cwd?: string };

function fakeHost(o: { fail?: string; head?: string; machine?: string; exists?: boolean; stderr?: string } = {}) {
  const calls: Call[] = [];
  const h: RepoHost & { calls: Call[] } = {
    calls,
    machine: o.machine ?? 'local',
    root: async () => '/r',
    readFile: async () => null,
    run: async (argv, opts) => {
      calls.push({ argv, env: opts?.env, cwd: opts?.cwd });
      let i = 1;
      while (argv[0] === 'git' && argv[i] === '-c') i += 2;
      const verb = argv[0] === 'git' ? argv[i] : argv[0];
      if (o.fail === verb) return { code: 1, stdout: '', stderr: o.stderr ?? 'fatal: nope\nmore' };
      if (verb === 'rev-parse') return { code: 0, stdout: `${o.head ?? SHA}\n`, stderr: '' };
      if (verb === 'ls-files') return { code: 0, stdout: 'README\0src/a.ts\0', stderr: '' };
      if (verb === 'test') return { code: o.exists ? 0 : 1, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  return h;
}

describe('cloneRepo', () => {
  it('clones with hooks, LFS and submodules off', async () => {
    const h = fakeHost();
    await cloneRepo(h, { owner: 'a', repo: 'b', ref: 'main', sha: SHA, useGh: true, ghPath: '/opt/homebrew/bin/gh' });
    const clone = h.calls.find((c) => c.argv.includes('clone'))!;
    expect(clone.argv.slice(0, 5)).toEqual(['git', '-c', 'credential.helper=', '-c', "credential.helper=!'/opt/homebrew/bin/gh' auth git-credential"]);
    expect(clone.argv).toEqual(expect.arrayContaining(['clone', '--depth', '1', '--no-recurse-submodules', '--branch=main', 'https://github.com/a/b.git']));
    expect(clone.argv).not.toContain('gh');
    expect(clone.env).toMatchObject({ GIT_LFS_SKIP_SMUDGE: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null', GIT_CONFIG_KEY_1: 'core.symlinks', GIT_CONFIG_VALUE_1: 'false' });
  });
  it('uses git clone over https without gh, and returns the folder and files', async () => {
    const h = fakeHost();
    const r = await cloneRepo(h, { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: false });
    const argv = h.calls.find((c) => c.argv.includes('clone'))!.argv;
    expect(argv).toEqual(expect.arrayContaining(['git', 'clone', 'https://github.com/a/b.git']));
    expect(argv).not.toContain('credential.helper=');
    expect(r).toEqual({ dir: `/r/a__b@${'b'.repeat(12)}`, files: ['README', 'src/a.ts'] });
    expect(h.calls.some((c) => c.argv[0] === 'mv')).toBe(true);
  });
  it('fetches a SHA ref into an empty clone', async () => {
    const h = fakeHost();
    await cloneRepo(h, { owner: 'a', repo: 'b', ref: 'bbbbbbb', sha: SHA, useGh: false });
    const clone = h.calls.find((c) => c.argv.includes('clone'))!;
    expect(clone.argv).toContain('--no-checkout');
    expect(h.calls.some((c) => c.argv.join(' ') === `git fetch --depth 1 origin ${SHA}`)).toBe(true);
    expect(h.calls.some((c) => c.argv[1] === 'checkout')).toBe(true);
  });
  it('reuses an existing clone and removes the temporary one', async () => {
    const h = fakeHost({ exists: true });
    const r = await cloneRepo(h, { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: false });
    expect(h.calls.some((c) => c.argv[0] === 'mv')).toBe(false);
    expect(h.calls.at(-1)!.argv.slice(0, 2)).toEqual(['rm', '-rf']);
    expect(r.dir).toBe(`/r/a__b@${'b'.repeat(12)}`);
  });
  it('failed clone leaves nothing behind', async () => {
    const h = fakeHost({ fail: 'clone' });
    await expect(cloneRepo(h, { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: true, ghPath: '/bin/gh' })).rejects.toBeInstanceOf(RepoError);
    expect(h.calls.at(-1)!.argv.slice(0, 2)).toEqual(['rm', '-rf']);
  });
  it('words a failure with the first stderr line', async () => {
    await expect(cloneRepo(fakeHost({ fail: 'clone' }), { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: true, ghPath: '/bin/gh' }))
      .rejects.toMatchObject({ code: 'failed', message: "Couldn't clone a/b: fatal: nope" });
  });
  it('rejects a clone whose HEAD is not the resolved commit', async () => {
    const h = fakeHost({ head: 'c'.repeat(40) });
    await expect(cloneRepo(h, { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: false })).rejects.toMatchObject({ code: 'failed' });
    expect(h.calls.at(-1)!.argv.slice(0, 2)).toEqual(['rm', '-rf']);
  });
  it('a private repo failing on the server asks for gh there', async () => {
    const h = fakeHost({ fail: 'clone', machine: 'ssh:box', stderr: 'fatal: could not read Username for https://github.com' });
    await expect(cloneRepo(h, { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: false }))
      .rejects.toMatchObject({ code: 'no-gh', message: expect.stringContaining('gh auth login') });
  });
  it('needs the absolute gh path for a local clone with gh', async () => {
    await expect(cloneRepo(fakeHost(), { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: true })).rejects.toMatchObject({ code: 'failed' });
    await expect(cloneRepo(fakeHost({ machine: 'ssh:box' }), { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: true })).resolves.toBeTruthy();
  });
  it('refuses a ref that looks like an option', async () => {
    await expect(cloneRepo(fakeHost(), { owner: 'a', repo: 'b', ref: '--upload-pack=x', sha: SHA, useGh: false })).rejects.toMatchObject({ code: 'bad-ref' });
  });
});

describe('sshHost', () => {
  it('quotes argv and runs under the login shell', async () => {
    const runs: string[] = [];
    const h = sshHost('box', 'inst1', async (_host, cmd) => { runs.push(cmd); return { code: 0, stdout: '', stderr: '' }; });
    await h.run(['git', 'ls-files', '-z'], { cwd: '/r/a b', env: { X: '1' } });
    expect(runs[0]).toMatch(/^"\$SHELL" -lc '/);
    expect(runs[0]).toContain("'/r/a b'");
  });
  it('drops login banners before the command output', async () => {
    const h = sshHost('box', 'inst1', async () => ({ code: 0, stdout: 'Welcome!\nLERNA-OUT-BEGIN\nREADME\0', stderr: '' }));
    expect((await h.run(['git', 'ls-files', '-z'])).stdout).toBe('README\0');
  });
  it('resolves the real repos folder', async () => {
    const h = sshHost('box', 'inst1', async () => ({ code: 0, stdout: 'banner\n/home/u/.lerna-remote/inst1/repos\n', stderr: '' }));
    expect(await h.root()).toBe('/home/u/.lerna-remote/inst1/repos');
    expect(h.machine).toBe('ssh:box');
  });
  it('readFile is null when missing', async () => {
    const h = sshHost('box', 'i', async () => ({ code: 1, stdout: '', stderr: '' }));
    expect(await h.readFile('/x', 10)).toBeNull();
  });
});

describe('sshHost with hostile values', () => {
  it('passes quotes, semicolons and spaces through literally', () => {
    const hostile = "it's; rm -rf ~ $(echo x) `id`";
    let cmd = '';
    const h = sshHost('box', 'i', async (_h, c) => { cmd = c; return { code: 0, stdout: '', stderr: '' }; });
    return h.run(['printf', '%s|%s', hostile, '$HOME'], { env: { V: hostile }, timeoutMs: 5000 }).then(() => {
      const out = execFileSync('sh', ['-c', cmd], { encoding: 'utf8', env: { ...process.env, SHELL: '/bin/sh' } });
      expect(out.split('LERNA-OUT-BEGIN\n')[1]).toBe(`${hostile}|$HOME`);
    });
  });
  it('wraps a timeout so the server enforces it', async () => {
    const runs: { cmd: string; t?: number }[] = [];
    const h = sshHost('box', 'i', async (_h, cmd, _s, t) => { runs.push({ cmd, t }); return { code: 124, stdout: '', stderr: '' }; });
    const r = await h.run(['git', 'clone'], { timeoutMs: 300_000 });
    expect(runs[0].cmd).toContain('timeout -k 5 300');
    expect(runs[0].t).toBeGreaterThan(300_000);
    expect(r.stderr).toContain('Timed out');
  });
  it('fails instead of returning truncated output', async () => {
    const h = sshHost('box', 'i', async () => ({ code: 0, stdout: 'a\0', stderr: '', truncated: true }));
    expect((await h.run(['git', 'ls-files', '-z'])).code).not.toBe(0);
  });
  it('readFile returns exact bytes via base64, ignoring a banner before the marker', async () => {
    const bytes = Buffer.from([0, 255, 1, 2]);
    const h = sshHost('box', 'i', async (_h, cmd) => ({ code: 0, stdout: cmd.includes('base64') ? `Welcome AAAA\nLERNA-OUT-BEGIN\n${bytes.toString('base64')}` : '/r\n', stderr: '' }));
    expect(await h.readFile('/r/c/x', 10)).toEqual(bytes);
  });
  it('readFile is null without the marker', async () => {
    const h = sshHost('box', 'i', async (_h, cmd) => ({ code: 0, stdout: cmd.includes('base64') ? 'AAAA' : '/r\n', stderr: '' }));
    expect(await h.readFile('/r/c/x', 10)).toBeNull();
  });
  it('readFile strips base64 line wraps on the server and sizes the cap for them', async () => {
    let cmd = '';
    let cap = 0;
    const h = sshHost('box', 'i', async (_h, c, _s, _t, m) => { if (c.includes('base64')) { cmd = c; cap = m ?? 0; } return { code: 0, stdout: '/r\n', stderr: '' }; });
    await h.readFile('/r/c/x', 1 << 20);
    expect(cmd).toContain('| tr -d');
    expect(cap).toBeGreaterThan(Math.ceil(((1 << 20) + 1) * 4 / 3));
  });
  it('readFile script confines to one clone and really works under sh', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-ssh-'));
    try {
      const root = fs.realpathSync(tmp);
      fs.mkdirSync(`${root}/c1/d`, { recursive: true });
      fs.mkdirSync(`${root}/c2`);
      fs.mkdirSync(`${root}/.tmp-x`);
      fs.writeFileSync(`${root}/c1/d/f`, 'hello');
      fs.writeFileSync(`${root}/c2/g`, 'other');
      fs.writeFileSync(`${root}/.tmp-x/t`, 'tmp');
      fs.symlinkSync(`${root}/c2`, `${root}/c1/sib`);
      fs.symlinkSync(`${root}/c1/d/f`, `${root}/c1/ln`);
      const h = sshHost('box', 'i', async (_h, cmd) => {
        if (!/base64/.test(cmd)) return { code: 0, stdout: `${root}\n`, stderr: '' };
        try { return { code: 0, stdout: execFileSync('sh', ['-c', cmd], { encoding: 'utf8' }), stderr: '' }; } catch (e) { return { code: (e as { status: number }).status, stdout: '', stderr: '' }; }
      });
      expect((await h.readFile(`${root}/c1/d/f`, 100))?.toString()).toBe('hello');
      expect(await h.readFile(`${root}/c1/sib/g`, 100)).toBeNull();
      expect(await h.readFile(`${root}/c1/ln`, 100)).toBeNull();
      expect(await h.readFile(`${root}/.tmp-x/t`, 100)).toBeNull();
      expect(await h.readFile(`${root}/c1/../c2/g`, 100)).toBeNull();
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('localHost', () => {
  it('root() is the real path under a symlinked LERNA_HOME', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-symhome-')));
    const prev = process.env.LERNA_HOME;
    try {
      fs.mkdirSync(path.join(tmp, 'real'));
      fs.symlinkSync(path.join(tmp, 'real'), path.join(tmp, 'link'));
      process.env.LERNA_HOME = path.join(tmp, 'link');
      const h = localHost();
      const root = await h.root();
      expect(root).toBe(path.join(tmp, 'real', 'repos'));
      fs.mkdirSync(path.join(root, 'a__b@1'));
      fs.writeFileSync(path.join(root, 'a__b@1', 'f.txt'), 'ok');
      expect((await h.readFile(path.join(root, 'a__b@1', 'f.txt'), 10))?.toString()).toBe('ok');
    } finally {
      if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
  it('refuses a symlink that leaves the repos folder, and reads normal files', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-sym-'));
    const prev = process.env.LERNA_HOME;
    process.env.LERNA_HOME = path.join(tmp, 'home');
    try {
      const h = localHost();
      const clone = path.join(await h.root(), 'a__b@123');
      fs.mkdirSync(path.join(clone, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'secret'), 'SECRET');
      fs.writeFileSync(path.join(clone, 'ok.txt'), 'fine');
      fs.symlinkSync(path.join(tmp, 'secret'), path.join(clone, 'README.md'));
      fs.symlinkSync(tmp, path.join(clone, 'linkdir'));
      expect((await h.readFile(path.join(clone, 'ok.txt'), 100))?.toString()).toBe('fine');
      expect(await h.readFile(path.join(clone, 'README.md'), 100)).toBeNull();
      expect(await h.readFile(path.join(clone, 'linkdir', 'secret'), 100)).toBeNull();
      // a symlink from one clone into a sibling clone, and a .tmp-* folder
      const sib = path.join(await h.root(), 'c__d@456');
      fs.mkdirSync(sib);
      fs.writeFileSync(path.join(sib, 'x'), 'sibling');
      fs.symlinkSync(sib, path.join(clone, 'tosib'));
      expect(await h.readFile(path.join(clone, 'tosib', 'x'), 100)).toBeNull();
      expect((await h.readFile(path.join(sib, 'x'), 100))?.toString()).toBe('sibling');
      fs.mkdirSync(path.join(await h.root(), '.tmp-abc'));
      fs.writeFileSync(path.join(await h.root(), '.tmp-abc', 'y'), 'y');
      expect(await h.readFile(path.join(await h.root(), '.tmp-abc', 'y'), 100)).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
  it('kills the whole process group on timeout', async () => {
    const t0 = Date.now();
    const r = await localHost().run(['sh', '-c', 'sleep 30 & sleep 30'], { timeoutMs: 300 });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.stderr).toContain('Timed out');
  });
});
