import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import { createFilesService } from '@/lib/files/service';
import { localFilesHost } from '@/lib/files/host';
import { POST, DELETE } from '@/app/api/lessons/[id]/files/route';
import { POST as check } from '@/app/api/lessons/[id]/files/check/route';
import { GET as getLesson } from '@/app/api/lessons/[id]/route';
import { LIMITS } from '@/lib/files/limits';
import nextConfig from '../../next.config';

const g = globalThis as unknown as { __lerna?: unknown };
const b64 = (s: string) => Buffer.from(s).toString('base64');
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) =>
  new Request('http://127.0.0.1:3000/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const del = (qs: string) => new Request(`http://127.0.0.1:3000/x${qs}`, { method: 'DELETE' });

let tmp: string, home: string, prev: string | undefined, repo: Repo, id: string, busy: boolean;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-lf-'));
  home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  prev = process.env.LERNA_HOME;
  process.env.LERNA_HOME = path.join(tmp, 'lerna');
  repo = createRepo(openDb(':memory:'));
  id = repo.createLesson('L').id;
  busy = false;
  const local = localFilesHost();
  const files = createFilesService({
    repo, local, runHost: () => local, config: () => ({ transport: 'local', claudePath: null }), home, isBusy: () => busy,
  });
  g.__lerna = { repo, files, lessons: { isBusy: () => false } };
});
afterEach(() => {
  delete g.__lerna;
  if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('POST /files', () => {
  it('adds uploads and allowed paths', async () => {
    fs.writeFileSync(path.join(home, 'n.txt'), 'hi');
    fs.mkdirSync(path.join(home, 'proj'));
    const res = await POST(post({ uploads: [{ name: 'a.md', data: b64('# a') }], paths: ['~/n.txt', '~/proj', '~/missing'] }), ctx(id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.files.map((f: { name: string }) => f.name).sort()).toEqual(['a.md', 'n.txt']);
    expect(body.folders).toHaveLength(1);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0].path).toBe('~/missing');
  });
  it('parses an upload body over 10 MB (a 9 MB file as base64 JSON)', async () => {
    const data = Buffer.alloc(9 * 1024 * 1024, 0x61).toString('base64');
    const req = post({ uploads: [{ name: 'big.txt', data }] });
    const res = await POST(req, ctx(id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.errors).toEqual([]);
    expect(body.files).toMatchObject([{ name: 'big.txt', size: 9 * 1024 * 1024 }]);
  });
  it("Next's proxy buffers request bodies big enough for a 50 MB paper PDF as base64 JSON", () => {
    const max = nextConfig.experimental?.proxyClientMaxBodySize;
    expect(typeof max).toBe('number');
    expect(max as number).toBeGreaterThanOrEqual(Math.ceil(LIMITS.paperBytes / 3) * 4 + 64 * 1024);
  });
  it('accepts an empty body object', async () => {
    const res = await POST(post({}), ctx(id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ files: [], folders: [], errors: [] });
  });
  it('404 for an unknown lesson', async () => {
    expect((await POST(post({ paths: [] }), ctx('nope'))).status).toBe(404);
  });
  it('400 for malformed bodies', async () => {
    const bad: unknown[] = [
      null, [], 'x', { uploads: 'x' }, { paths: 'x' }, { uploads: [{ name: 'a' }] }, { uploads: [{ data: 'a' }] },
      { uploads: [{ name: 1, data: 'a' }] }, { uploads: [null] }, { paths: [1] }, { paths: [null] },
      { paths: Array(21).fill('~/a') }, { uploads: Array(21).fill({ name: 'a.md', data: '' }) },
    ];
    for (const b of bad) expect((await POST(post(b), ctx(id))).status, JSON.stringify(b)).toBe(400);
    expect((await POST(new Request('http://x/', { method: 'POST', body: 'not json' }), ctx(id))).status).toBe(400);
  });
  it('allows exactly 20 entries', async () => {
    const res = await POST(post({ paths: Array(20).fill('~/missing') }), ctx(id));
    expect(res.status).toBe(200);
    expect((await res.json()).errors).toHaveLength(20);
  });
  it('409 with a message when a folder is added while busy', async () => {
    fs.mkdirSync(path.join(home, 'proj'));
    busy = true;
    const res = await POST(post({ paths: ['~/proj'] }), ctx(id));
    expect(res.status).toBe(409);
    expect(typeof (await res.json()).error).toBe('string');
  });
});

describe('DELETE /files', () => {
  it('removes a file and returns the rest', async () => {
    await POST(post({ uploads: [{ name: 'a.md', data: b64('a') }, { name: 'b.md', data: b64('b') }] }), ctx(id));
    const res = await DELETE(del('?name=a.md'), ctx(id));
    expect(res.status).toBe(200);
    expect((await res.json()).files.map((f: { name: string }) => f.name)).toEqual(['b.md']);
  });
  it('400 without a name, 404 for an unknown name or lesson', async () => {
    expect((await DELETE(del(''), ctx(id))).status).toBe(400);
    expect((await DELETE(del('?name='), ctx(id))).status).toBe(400);
    expect((await DELETE(del('?name=zzz.md'), ctx(id))).status).toBe(404);
    expect((await DELETE(del('?name=a.md'), ctx('nope'))).status).toBe(404);
  });
});

describe('POST /files/check', () => {
  it('lists paths that need asking', async () => {
    fs.writeFileSync(path.join(home, 'n.txt'), 'hi');
    const res = await check(post({ text: 'look at ~/n.txt please' }), ctx(id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ask: [{ path: '~/n.txt', kind: 'file' }] });
  });
  it('400 without text, 404 for an unknown lesson', async () => {
    expect((await check(post({}), ctx(id))).status).toBe(400);
    expect((await check(post({ text: 1 }), ctx(id))).status).toBe(400);
    expect((await check(post({ text: 'x' }), ctx('nope'))).status).toBe(404);
  });
});

describe('GET /lessons/:id', () => {
  it('includes files', async () => {
    await POST(post({ uploads: [{ name: 'a.md', data: b64('a') }] }), ctx(id));
    const body = await (await getLesson(new Request('http://x/'), ctx(id))).json();
    expect(body.files.map((f: { name: string }) => f.name)).toEqual(['a.md']);
  });
});
