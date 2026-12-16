import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { RepoError } from '@/lib/repo/meta';
import { POST } from '@/app/api/repos/route';
import { GET as getTree } from '@/app/api/repos/[rid]/tree/route';
import { GET as getFile } from '@/app/api/repos/[rid]/file/route';
import { proxyVerdict } from '../client/proxyGuard';

const g = globalThis as unknown as { __lerna?: unknown };
const ID = 'a__b@aaaaaaaaaaaa';
const readCalls: string[] = [];
const ctx = (rid: string) => ({ params: Promise.resolve({ rid }) });
const post = (body: unknown) =>
  new Request('http://127.0.0.1:3000/api/repos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const fileReq = (p?: string) => new Request(`http://127.0.0.1:3000/api/repos/x/file${p === undefined ? '' : `?path=${encodeURIComponent(p)}`}`);
const FILES = ['README.md', 'src/a.ts'];
const known = new Set(FILES);

beforeEach(() => {
  readCalls.length = 0;
  g.__lerna = {
    repos: {
      get: async (ref: string) => {
        const codes = ['bad-ref', 'not-found', 'too-large', 'bad-subpath', 'no-gh', 'offline', 'failed'];
        if (codes.includes(ref)) throw new RepoError(ref as never, `m-${ref}`);
        if (ref === 'boom') throw new Error('x');
        return { id: ID };
      },
      tree: (id: string) => (id === ID ? { files: FILES, subpath: '' } : null),
      readFile: async (_id: string, p: string) => {
        if (!known.has(p)) throw new RepoError('bad-ref', 'no');
        readCalls.push(p);
        return p === 'README.md' ? { text: 'hi' } : { notShown: true };
      },
    },
  };
});
afterEach(() => { delete g.__lerna; });

describe('POST /api/repos', () => {
  it('passes the request guard for same-origin JSON', () => {
    expect(proxyVerdict('/api/repos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).toBeNull();
  });
  it('returns the repo', async () => {
    const res = await POST(post({ ref: 'https://github.com/a/b' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: ID });
  });
  it('maps codes to 400 or 502', async () => {
    for (const [code, status] of [['bad-ref', 400], ['not-found', 400], ['too-large', 400], ['bad-subpath', 400], ['no-gh', 400], ['offline', 502], ['failed', 502]] as const) {
      const res = await POST(post({ ref: code }));
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: `m-${code}`, code });
    }
    const res = await POST(post({ ref: 'boom' }));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe('failed');
  });
  it('400 for a missing or oversized ref', async () => {
    for (const b of [{}, { ref: 5 }, { ref: 'a'.repeat(2001) }]) expect((await POST(post(b))).status).toBe(400);
    expect((await POST(new Request('http://x', { method: 'POST', body: 'nope' }))).status).toBe(400);
  });
});

describe('GET /api/repos/[rid]/tree', () => {
  it('lists files', async () => {
    const res = await getTree(new Request('http://x'), ctx(encodeURIComponent(ID)));
    expect(await res.json()).toEqual({ files: FILES, subpath: '' });
  });
  it('404 for an unknown repo', async () => {
    expect((await getTree(new Request('http://x'), ctx('nope'))).status).toBe(404);
    expect((await getTree(new Request('http://x'), ctx('%E0%A4%A'))).status).toBe(404);
  });
});

describe('GET /api/repos/[rid]/file', () => {
  it('returns text or notShown', async () => {
    expect(await (await getFile(fileReq('README.md'), ctx(ID))).json()).toEqual({ text: 'hi' });
    expect(await (await getFile(fileReq('src/a.ts'), ctx(ID))).json()).toEqual({ notShown: true });
  });
  it('file route refuses paths outside the clone', async () => {
    for (const p of ['../../etc/passwd', '/etc/passwd', 'src/../../x', 'nope.ts', undefined]) {
      expect((await getFile(fileReq(p), ctx(ID))).status).toBe(400);
    }
    expect(readCalls).toEqual([]);
  });
  it('404 for an unknown repo', async () => {
    expect((await getFile(fileReq('README.md'), ctx('nope'))).status).toBe(404);
  });
});
