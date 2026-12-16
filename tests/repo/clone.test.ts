import { describe, it, expect } from 'vitest';
import { cloneRepo } from '@/lib/repo/clone';
import { sshHost, type RepoHost } from '@/lib/repo/host';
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
      const verb = argv[0] === 'gh' ? 'clone' : argv[0] === 'git' ? argv[1] : argv[0];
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
    await cloneRepo(h, { owner: 'a', repo: 'b', ref: 'main', sha: SHA, useGh: true });
    const clone = h.calls.find((c) => c.argv.includes('clone'))!;
    expect(clone.argv.slice(0, 4)).toEqual(['gh', 'repo', 'clone', 'a/b']);
    expect(clone.argv).toEqual(expect.arrayContaining(['--depth', '1', '--no-recurse-submodules', '--branch=main']));
    expect(clone.env).toMatchObject({ GIT_LFS_SKIP_SMUDGE: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null' });
  });
  it('uses git clone over https without gh, and returns the folder and files', async () => {
    const h = fakeHost();
    const r = await cloneRepo(h, { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: false });
    expect(h.calls.find((c) => c.argv.includes('clone'))!.argv).toEqual(expect.arrayContaining(['git', 'clone', 'https://github.com/a/b.git']));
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
    await expect(cloneRepo(h, { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: true })).rejects.toBeInstanceOf(RepoError);
    expect(h.calls.at(-1)!.argv.slice(0, 2)).toEqual(['rm', '-rf']);
  });
  it('words a failure with the first stderr line', async () => {
    await expect(cloneRepo(fakeHost({ fail: 'clone' }), { owner: 'a', repo: 'b', ref: null, sha: SHA, useGh: true }))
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
