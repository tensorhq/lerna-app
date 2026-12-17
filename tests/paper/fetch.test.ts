import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import { createPaperFetcher, PaperError } from '@/lib/paper/fetch';
import { paperDir, readPaperText, pdfPath } from '@/lib/paper/store';

const fx = (n: string) => fs.readFileSync(path.join(__dirname, '../fixtures/paper', n));
const PDF = fx('tiny.pdf');
const ATOM = fx('tiny.atom.xml').toString('utf8');
const EPRINT = fx('tiny.eprint.tar.gz');
const EMPTY_FEED = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>arXiv Query</title></feed>';

type Route = Response | (() => Response | Promise<Response>) | Error;
type Routes = { atom?: Route; pdf?: Route; eprint?: Route };
const ok = (b: BodyInit, headers: Record<string, string> = {}) => new Response(b, { status: 200, headers });

function fake(routes: Routes = {}) {
  const calls: { url: string; ua: string | null }[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ua: new Headers(init?.headers).get('User-Agent') });
    const r = url.includes('/api/query') ? routes.atom ?? ok(ATOM)
      : url.includes('/pdf/') ? routes.pdf ?? ok(PDF)
      : routes.eprint ?? ok(EPRINT);
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r() : r.clone();
  }) as typeof fetch;
  return { f, calls };
}

let home: string;
let prev: string | undefined;
let repo: Repo;
beforeEach(() => {
  prev = process.env.LERNA_HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-paper-'));
  process.env.LERNA_HOME = home;
  repo = createRepo(openDb(':memory:'));
});
afterEach(() => {
  if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
  fs.rmSync(home, { recursive: true, force: true });
});

const errOf = async (p: Promise<unknown>) => p.then(() => null, (e) => e as PaperError);

describe('createPaperFetcher', () => {
  it('fetches metadata, pdf and e-print and stores all of it', async () => {
    const { f, calls } = fake();
    const paper = await createPaperFetcher({ repo, fetch: f }).get('1706.03762');
    expect(calls.map((c) => c.url)).toEqual([
      'https://export.arxiv.org/api/query?id_list=1706.03762',
      'https://arxiv.org/pdf/1706.03762v1',
      'https://arxiv.org/e-print/1706.03762v1',
    ]);
    expect(calls.every((c) => c.ua === 'Lerna')).toBe(true);
    expect(paper).toMatchObject({ id: '1706.03762v1', arxivId: '1706.03762', version: 1, title: 'Tiny Attention Paper', hasSource: true, pages: 2 });
    expect(repo.getPaper('1706.03762v1')).toEqual(paper);
    const dir = paperDir('1706.03762v1');
    expect(dir).toBe(path.join(home, 'papers', '1706.03762v1'));
    expect(fs.readdirSync(dir).sort()).toEqual(['meta.json', 'pages.json', 'paper.pdf', 'source.tex']);
    expect(fs.readFileSync(pdfPath('1706.03762v1')).equals(PDF)).toBe(true);
    const text = readPaperText('1706.03762v1')!;
    expect(text.pages).toHaveLength(2);
    expect(text.source).toContain('We replace the softmax');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))).toMatchObject({ id: '1706.03762v1', title: 'Tiny Attention Paper' });
    expect(fs.readdirSync(path.join(home, 'papers'))).toEqual(['1706.03762v1']);
  });

  it('uses the stored copy for a versioned ref', async () => {
    const { f, calls } = fake();
    const fetcher = createPaperFetcher({ repo, fetch: f });
    await fetcher.get('1706.03762');
    const n = calls.length;
    const again = await fetcher.get('1706.03762v1');
    expect(again.id).toBe('1706.03762v1');
    expect(calls.length).toBe(n);
  });

  it('shares one set of fetches between concurrent gets', async () => {
    const { f, calls } = fake();
    const fetcher = createPaperFetcher({ repo, fetch: f });
    const [a, b] = await Promise.all([fetcher.get('1706.03762'), fetcher.get('1706.03762')]);
    expect(a).toEqual(b);
    expect(calls).toHaveLength(3);
  });

  it('still succeeds, without source, when the e-print is a PDF or fails', async () => {
    for (const eprint of [ok(PDF), new Response('nope', { status: 500 }), new TypeError('fetch failed')]) {
      const r = createRepo(openDb(':memory:'));
      const { f } = fake({ eprint });
      const paper = await createPaperFetcher({ repo: r, fetch: f }).get('1706.03762');
      expect(paper.hasSource).toBe(false);
      expect(fs.existsSync(path.join(paperDir(paper.id), 'source.tex'))).toBe(false);
      expect(readPaperText(paper.id)!.source).toBeNull();
    }
  });

  it('maps failures to codes and messages', async () => {
    const get = (routes: Routes, ref = '1706.03762', extra: object = {}) =>
      errOf(createPaperFetcher({ repo, fetch: fake(routes).f, ...extra }).get(ref));
    let e = await get({ atom: ok(EMPTY_FEED) });
    expect([e?.code, e?.message]).toEqual(['not-found', 'arXiv has no paper with that ID.']);
    e = await get({ atom: ok(ATOM.replace('We replace the softmax with a kernel.', 'This paper has been withdrawn by the author.')), pdf: new Response('', { status: 404 }) });
    expect([e?.code, e?.message]).toEqual(['withdrawn', 'That paper was withdrawn on arXiv.']);
    e = await get({ atom: new TypeError('fetch failed') });
    expect([e?.code, e?.message]).toEqual(['offline', 'Couldn’t reach arXiv. Check your connection and try again.']);
    e = await get({ pdf: ok(PDF, { 'content-length': '5000' }) }, '1706.03762', { maxPdfBytes: 1000 });
    expect([e?.code, e?.message]).toEqual(['too-large', 'That PDF is over 50 MB, too large to open.']);
    e = await get({ pdf: ok(PDF) }, '1706.03762', { maxPdfBytes: 100 });
    expect(e?.code).toBe('too-large');
    e = await get({}, 'not a paper');
    expect([e?.code, e?.message]).toEqual(['bad-ref', 'That doesn’t look like an arXiv link or ID.']);
    e = await get({ pdf: new Response('x', { status: 503 }) });
    expect(e?.code).toBe('failed');
    e = await get({ pdf: ok('not a pdf') });
    expect(e?.code).toBe('failed');
    expect(e).toBeInstanceOf(PaperError);
    expect(fs.existsSync(path.join(home, 'papers'))).toBe(false);
  });

  it('returns the newest stored version for a bare id while offline', async () => {
    const stored = { id: '1706.03762v2', arxivId: '1706.03762', version: 2, title: 'T', authors: [], published: '2017-06-12',
      abstract: '', url: 'https://arxiv.org/abs/1706.03762v2', hasSource: false, pages: 3, fetchedAt: 1 , origin: 'arxiv' as const, fileName: null};
    repo.putPaper(stored);
    const { f } = fake({ atom: new TypeError('fetch failed') });
    expect(await createPaperFetcher({ repo, fetch: f }).get('1706.03762')).toEqual(stored);
    const e = await errOf(createPaperFetcher({ repo, fetch: f }).get('1706.03762v1'));
    expect(e?.code).toBe('offline');
  });

  it('falls back to the newest stored version when arXiv fails (not just offline)', async () => {
    const stored = { id: '1706.03762v2', arxivId: '1706.03762', version: 2, title: 'T', authors: [], published: '2017-06-12',
      abstract: '', url: 'https://arxiv.org/abs/1706.03762v2', hasSource: false, pages: 3, fetchedAt: 1 , origin: 'arxiv' as const, fileName: null};
    repo.putPaper(stored);
    const { f } = fake({ atom: new Response('x', { status: 503 }) });
    expect(await createPaperFetcher({ repo, fetch: f }).get('1706.03762')).toEqual(stored);
  });

  it('re-downloads a stored row whose files are missing', async () => {
    const { f, calls } = fake();
    const fetcher = createPaperFetcher({ repo, fetch: f });
    const first = await fetcher.get('1706.03762');
    fs.rmSync(paperDir(first.id), { recursive: true, force: true });
    expect(readPaperText(first.id)).toBeNull();
    const n = calls.length;
    const again = await fetcher.get('1706.03762v1');
    expect(calls.length).toBeGreaterThan(n);
    expect(again.id).toBe(first.id);
    expect(readPaperText(first.id)).not.toBeNull();
    expect(fs.existsSync(pdfPath(first.id))).toBe(true);
    fs.rmSync(pdfPath(first.id));
    const n2 = calls.length;
    await fetcher.get('1706.03762');
    expect(calls.length).toBeGreaterThan(n2);
    expect(fs.existsSync(pdfPath(first.id))).toBe(true);
  });

  it('aborts on timeout and reports offline', async () => {
    const slow = ((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal!.reason));
    })) as typeof fetch;
    const e = await errOf(createPaperFetcher({ repo, fetch: slow, timeoutMs: 20 }).get('1706.03762'));
    expect(e?.code).toBe('offline');
  });

  it('honors LERNA_ARXIV_BASE', async () => {
    process.env.LERNA_ARXIV_BASE = 'http://127.0.0.1:9';
    try {
      const { f, calls } = fake();
      await createPaperFetcher({ repo, fetch: f }).get('1706.03762');
      expect(calls.map((c) => c.url)).toEqual([
        'http://127.0.0.1:9/api/query?id_list=1706.03762',
        'http://127.0.0.1:9/pdf/1706.03762v1',
        'http://127.0.0.1:9/e-print/1706.03762v1',
      ]);
    } finally { delete process.env.LERNA_ARXIV_BASE; }
  });
});
