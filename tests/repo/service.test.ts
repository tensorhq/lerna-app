import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { createRepoService } from '@/lib/repo/service';
import { readIndex } from '@/lib/repo/index';
import { RepoError, type GithubApi } from '@/lib/repo/meta';
import type { RepoHost } from '@/lib/repo/host';

const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const FILES = ['README.md', 'src/a.ts', 'docs/guide/x.md', 'big.bin', 'assets/logo.png', 'logo.svg'];

const api = (shas: Record<string, string> = { main: SHA, 'feature/x': SHA2 }): GithubApi => ({
  authed: async () => true,
  ghPath: () => '/bin/gh',
  async get(p) {
    if (/^repos\/[^/]+\/[^/]+$/.test(p)) return { status: 200, json: { size: 10, default_branch: 'main', description: 'd', language: 'TypeScript', private: false } };
    const m = /\/commits\/(.+)$/.exec(p);
    const sha = m ? shas[decodeURIComponent(m[1])] : undefined;
    return sha ? { status: 200, json: { sha } } : { status: 404, json: null };
  },
});

let home: string;
let prev: string | undefined;
let readFile: ReturnType<typeof vi.fn>;
let host: RepoHost;
let clone: ReturnType<typeof vi.fn>;
let db: ReturnType<typeof createRepo>;
const make = (a = api()) => createRepoService({ db, api: a, host: () => host, clone: clone as never, now: () => 7 });

beforeEach(() => {
  prev = process.env.LERNA_HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-repo-svc-'));
  process.env.LERNA_HOME = home;
  db = createRepo(openDb(':memory:'));
  readFile = vi.fn(async () => Buffer.from('hello'));
  host = { machine: 'local', root: async () => '/r', run: async () => ({ code: 0, stdout: '', stderr: '' }), readFile: readFile as never };
  clone = vi.fn(async (_h: RepoHost, a: { owner: string; repo: string; sha: string }) => {
    await new Promise((r) => setTimeout(r, 5));
    return { dir: `/r/${a.owner}__${a.repo}@${a.sha.slice(0, 12)}`, files: FILES };
  });
});
afterEach(() => {
  if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('repos.get', () => {
  it('concurrent gets share one clone', async () => {
    const s = make();
    const [a, b] = await Promise.all([s.get('https://github.com/a/b'), s.get('https://github.com/a/b')]);
    expect(clone).toHaveBeenCalledTimes(1);
    expect(a.id).toBe(`a__b@${'a'.repeat(12)}`);
    expect(b.id).toBe(a.id);
    expect(readIndex(a.id, 'local')).toEqual(FILES);
  });
  it('a second get of the same commit reuses it without cloning', async () => {
    const s = make();
    await s.get('https://github.com/a/b');
    const r = await s.get('https://github.com/a/b/tree/main/docs');
    expect(clone).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ref: 'main', subpath: 'docs', machine: 'local', url: 'https://github.com/a/b', clonedAt: 7 });
    expect(db.getRepo(r.id, 'local')?.subpath).toBe('');
    expect(db.getRepo(r.id, 'local')?.ref).toBeNull();
  });
  it('a reused get returns the requested subpath while the stored row is unchanged', async () => {
    const s = make();
    const first = await s.get('https://github.com/a/b/tree/main/src');
    const second = await s.get('https://github.com/a/b/tree/main/docs');
    expect(first.subpath).toBe('src');
    expect(second.subpath).toBe('docs');
    expect(db.getRepo(first.id, 'local')?.subpath).toBe('src');
  });
  it('two lessons keep their own subpath of one stored repo', async () => {
    const s = make();
    const a = await s.get('https://github.com/a/b/tree/main/src');
    const b = await s.get('https://github.com/a/b/tree/main/docs');
    const l1 = db.createLesson('one');
    const l2 = db.createLesson('two');
    db.setLessonRepo(l1.id, a);
    db.setLessonRepo(l2.id, b);
    expect(db.lessonRepo(l1.id)).toMatchObject({ subpath: 'src', ref: 'main' });
    expect(db.lessonRepo(l2.id)).toMatchObject({ subpath: 'docs', ref: 'main' });
  });
  it('clones again when the stored clone folder is gone', async () => {
    const s = make();
    await s.get('https://github.com/a/b');
    expect(clone).toHaveBeenCalledTimes(1);
    host.run = vi.fn(async (argv: string[]) => ({ code: argv[0] === 'test' ? 1 : 0, stdout: '', stderr: '' })) as never;
    await s.get('https://github.com/a/b');
    expect(clone).toHaveBeenCalledTimes(2);
    expect(host.run).toHaveBeenCalledWith(['test', '-d', `/r/a__b@${'a'.repeat(12)}`]);
  });
  it('records no ref when none was given, and a decoded ref and subpath from /tree/', async () => {
    const s = make();
    expect((await s.get('github.com/a/b')).ref).toBeNull();
    const r = await s.get('https://github.com/a/b/tree/feature%2Fx/docs/guide');
    expect(r).toMatchObject({ ref: 'feature/x', subpath: 'docs/guide', sha: SHA2 });
    expect(clone).toHaveBeenLastCalledWith(host, expect.objectContaining({ ref: 'feature/x', sha: SHA2, useGh: true, ghPath: '/bin/gh' }));
  });
  it('/tree/<ref>/<missing> is bad-subpath', async () => {
    const s = make();
    await expect(s.get('https://github.com/a/b/tree/main/nope')).rejects.toMatchObject({ code: 'bad-subpath', message: "There's no folder nope in a/b at main." });
  });
  it('rejects bad refs and unknown branches', async () => {
    const s = make();
    await expect(s.get('not a repo')).rejects.toMatchObject({ code: 'bad-ref' });
    await expect(s.get('https://github.com/a/b/tree/%E0%A4%A')).rejects.toMatchObject({ code: 'bad-ref' });
    await expect(s.get('https://github.com/a/b/tree/ghost/x')).rejects.toMatchObject({ code: 'not-found' });
    expect(clone).not.toHaveBeenCalled();
  });
  it('on a server, gh is decided by the server', async () => {
    const run = vi.fn(async () => ({ code: 1, stdout: '', stderr: '' }));
    host = { ...host, machine: 'ssh:h', run };
    await make().get('https://github.com/a/b');
    expect(run).toHaveBeenCalledWith(['sh', '-c', 'command -v gh >/dev/null && gh auth status >/dev/null 2>&1']);
    expect(clone).toHaveBeenCalledWith(host, expect.objectContaining({ useGh: false }));
  });
  it('on a server with gh signed in, the clone carries no path from this Mac', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
    host = { ...host, machine: 'ssh:h', run };
    await make().get('https://github.com/a/b');
    expect(clone).toHaveBeenCalledWith(host, expect.objectContaining({ useGh: true, ghPath: null }));
  });
});

describe('repos.readFile', () => {
  async function open() {
    const s = make();
    const r = await s.get('https://github.com/a/b');
    return { s, id: r.id };
  }
  it('reads an indexed file through the host with the 1 MB cap', async () => {
    const { s, id } = await open();
    expect(await s.readFile(id, 'src/a.ts')).toEqual({ text: 'hello' });
    expect(readFile).toHaveBeenCalledWith(`/r/${id}/src/a.ts`, 1_048_576);
  });
  it('refuses paths outside the clone or the index without reading', async () => {
    const { s, id } = await open();
    for (const p of ['../../etc/passwd', '/etc/passwd', 'src/../../x', 'src/../README.md', 'missing.ts', '']) {
      await expect(s.readFile(id, p)).rejects.toBeInstanceOf(RepoError);
    }
    await expect(s.readFile('nope@x', 'README.md')).rejects.toMatchObject({ code: 'bad-ref' });
    expect(readFile).not.toHaveBeenCalled();
  });
  it('treats a host miss as not found', async () => {
    const { s, id } = await open();
    readFile.mockResolvedValueOnce(null);
    await expect(s.readFile(id, 'README.md')).rejects.toMatchObject({ code: 'bad-ref' });
  });
  it('a 2 MB file is not shown', async () => {
    const { s, id } = await open();
    readFile.mockResolvedValueOnce(Buffer.alloc(1_048_577, 97));
    expect(await s.readFile(id, 'big.bin')).toEqual({ notShown: true });
  });
  it('a file with a NUL byte is not shown', async () => {
    const { s, id } = await open();
    readFile.mockResolvedValueOnce(Buffer.from([104, 0, 105]));
    expect(await s.readFile(id, 'big.bin')).toEqual({ notShown: true });
  });
  it('tree is null for an unknown repo', async () => {
    const { s, id } = await open();
    expect(s.tree(id)).toEqual({ files: FILES });
    expect(s.tree('zzz')).toBeNull();
  });
});

describe('repos.readImage', () => {
  async function open() {
    const s = make();
    const r = await s.get('https://github.com/a/b');
    return { s, id: r.id };
  }
  it('reads an indexed PNG with its type, capped at 5 MB', async () => {
    const { s, id } = await open();
    const r = await s.readImage(id, 'assets/logo.png');
    expect(r?.type).toBe('image/png');
    expect(readFile).toHaveBeenCalledWith(`/r/${id}/assets/logo.png`, 5 * 1_048_576 + 1);
  });
  it('refuses text files, files outside the index and oversized images; SVG is an image', async () => {
    const { s, id } = await open();
    expect(await s.readImage(id, 'README.md')).toBeNull();
    expect(await s.readImage(id, '../../etc/x.png')).toBeNull();
    expect(readFile).not.toHaveBeenCalled();
    readFile.mockResolvedValueOnce(Buffer.alloc(5 * 1_048_576 + 1));
    expect(await s.readImage(id, 'assets/logo.png')).toBeNull();
    expect((await s.readImage(id, 'logo.svg'))?.type).toBe('image/svg+xml');
  });
});
