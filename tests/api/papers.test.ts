import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { PaperError } from '@/lib/paper/fetch';
import { writePaper } from '@/lib/paper/store';
import { POST } from '@/app/api/papers/route';
import { GET as getPaper } from '@/app/api/papers/[pid]/route';
import { GET as getPdf } from '@/app/api/papers/[pid]/pdf/route';
import { proxyVerdict } from '../client/proxyGuard';
import type { Paper } from '@/lib/types';

const g = globalThis as unknown as { __lerna?: unknown };
const pdfBytes = fs.readFileSync(path.join(__dirname, '../fixtures/paper/tiny.pdf'));
const paper: Paper = { id: '1706.03762v1', arxivId: '1706.03762', version: 1, title: 'T', authors: ['A'], published: '2017-06-12',
  abstract: 'abs', url: 'https://arxiv.org/abs/1706.03762v1', hasSource: false, pages: 2, fetchedAt: 5 , origin: 'arxiv', fileName: null};
const ctx = (pid: string) => ({ params: Promise.resolve({ pid }) });
const post = (body: unknown) =>
  new Request('http://127.0.0.1:3000/api/papers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

let home: string;
let prev: string | undefined;
beforeEach(() => {
  prev = process.env.LERNA_HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-papers-api-'));
  process.env.LERNA_HOME = home;
  const repo = createRepo(openDb(':memory:'));
  repo.putPaper(paper);
  const { hasSource: _h, pages: _p, fetchedAt: _f, ...meta } = paper;
  writePaper(paper.id, { pdf: new Uint8Array(pdfBytes), source: null, meta, pages: ['one', 'two'] });
  g.__lerna = {
    repo,
    papers: { get: async (ref: string) => {
      if (ref === 'bad') throw new PaperError('bad-ref', 'That doesn’t look like an arXiv link or ID.');
      if (ref === 'down') throw new PaperError('offline', 'Couldn’t reach arXiv. Check your connection and try again.');
      if (ref === 'boom') throw new Error('x');
      return paper;
    } },
  };
});
afterEach(() => {
  delete g.__lerna;
  if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('POST /api/papers', () => {
  it('passes the request guard when it is a same-origin JSON POST', () => {
    expect(proxyVerdict('/api/papers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).toBeNull();
    expect(proxyVerdict('/api/papers', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).not.toBeNull();
  });
  it('returns the paper', async () => {
    const res = await POST(post({ ref: '1706.03762' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(paper);
  });
  it('maps error codes to 400 or 502', async () => {
    let res = await POST(post({ ref: 'bad' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'That doesn’t look like an arXiv link or ID.', code: 'bad-ref' });
    res = await POST(post({ ref: 'down' }));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe('offline');
    res = await POST(post({ ref: 'boom' }));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe('failed');
  });
  it('400 bad-ref for a missing or non-string ref', async () => {
    for (const b of [{}, { ref: 5 }, { ref: 'a'.repeat(2001) }]) {
      const res = await POST(post(b));
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('bad-ref');
    }
    expect((await POST(new Request('http://x', { method: 'POST', body: 'nope' }))).status).toBe(400);
  });
});

describe('GET /api/papers/[pid]', () => {
  it('returns the paper and its pages', async () => {
    const res = await getPaper(new Request('http://x'), ctx(paper.id));
    expect(await res.json()).toEqual({ paper, pages: ['one', 'two'] });
  });
  it('404 for traversal, unknown ids and bad shapes', async () => {
    for (const pid of ['../etc', '1706.03762v9', 'nover', '..%2Fx', 'a/b']) {
      expect((await getPaper(new Request('http://x'), ctx(pid))).status).toBe(404);
      expect((await getPdf(new Request('http://x'), ctx(pid))).status).toBe(404);
    }
  });
});

describe('GET /api/papers/[pid]/pdf', () => {
  it('returns the stored bytes with cache headers', async () => {
    const res = await getPdf(new Request('http://x'), ctx(paper.id));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');
    expect(Buffer.from(await res.arrayBuffer()).equals(pdfBytes)).toBe(true);
  });
});
