import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import { createLocalPapers } from '@/lib/paper/local';
import { paperDir, readPaperText } from '@/lib/paper/store';
import { PaperError } from '@/lib/paper/fetch';
import { makePdf } from './makePdf';

const body = [{ text: 'Body text of the paper.', size: 11, y: 600 }];
const big = [{ text: 'A Study of Kernels', size: 24, y: 700 }, { text: 'by somebody', size: 12, y: 660 }, ...body];

let home: string;
let prev: string | undefined;
let repo: Repo;
let local: ReturnType<typeof createLocalPapers>;
beforeEach(() => {
  prev = process.env.LERNA_HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-local-'));
  process.env.LERNA_HOME = home;
  repo = createRepo(openDb(':memory:'));
  local = createLocalPapers({ repo, home });
});
afterEach(() => {
  if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
  fs.rmSync(home, { recursive: true, force: true });
});
const errOf = async (p: Promise<unknown>) => p.then(() => null, (e) => e as PaperError);

describe('addLocalPaper', () => {
  it('stores a file paper under a content id, and the same bytes are the same paper', async () => {
    const pdf = makePdf(big, { Title: 'Kernel Methods Revisited', Author: 'Ada Lovelace; Alan Turing and Grace Hopper', CreationDate: 'D:20190304120000Z' });
    const a = await local.addLocalPaper(pdf, 'k.pdf');
    expect(a.id).toMatch(/^file-[0-9a-f]{12}$/);
    expect(a).toMatchObject({
      origin: 'file', fileName: 'k.pdf', arxivId: '', version: 0, url: '', abstract: '', hasSource: false, pages: 1,
      title: 'Kernel Methods Revisited', authors: ['Ada Lovelace', 'Alan Turing', 'Grace Hopper'], published: '2019',
    });
    expect(readPaperText(a.id)?.source).toBeNull();
    expect(readPaperText(a.id)?.pages[0]).toContain('Body text');
    expect(fs.existsSync(path.join(paperDir(a.id), 'source.tex'))).toBe(false);
    const b = await local.addLocalPaper(pdf, 'renamed.pdf');
    expect(b.id).toBe(a.id);
    expect(b.fileName).toBe('k.pdf');
    expect(repo.getPaper(a.id)).toEqual(a);
  });
  it('falls back from a junk metadata title to the biggest line on page 1', async () => {
    for (const t of ['Untitled', 'Microsoft Word - draft.docx', 'thesis_final.pdf', 'abc']) {
      const p = await local.addLocalPaper(makePdf([...big, { text: t, size: 8, y: 100 }], { Title: t }), 'x.pdf');
      expect(p.title).toBe('A Study of Kernels');
      expect(p.authors).toEqual([]);
      expect(p.published).toBe('');
    }
  });
  it('joins the items of the biggest line', async () => {
    const pdf = makePdf([{ text: 'Left half', size: 20, y: 700, x: 72 }, { text: 'right half', size: 20, y: 700, x: 300 }, ...body]);
    expect((await local.addLocalPaper(pdf, 'x.pdf')).title).toBe('Left half right half');
  });
  it('falls back to the file name without extension when there is no text', async () => {
    const p = await local.addLocalPaper(makePdf([]), 'My Thesis.v2.pdf');
    expect(p.title).toBe('My Thesis.v2');
  });
  it('refuses non-PDF bytes and oversize files', async () => {
    const e = await errOf(local.addLocalPaper(new Uint8Array([1, 2, 3, 4, 5]), 'x.pdf'));
    expect(e).toMatchObject({ code: 'bad-ref', message: 'That isn’t a PDF.' });
    const huge = new Uint8Array(52_428_801);
    expect(await errOf(local.addLocalPaper(huge, 'x.pdf'))).toMatchObject({ code: 'too-large', message: 'That PDF is over 50 MB, too large to open.' });
  });
  it('refuses a %PDF file pdf.js cannot read', async () => {
    expect(await errOf(local.addLocalPaper(new Uint8Array(Buffer.from('%PDF-1.4 junk')), 'x.pdf'))).toMatchObject({ code: 'bad-ref' });
  });
});

describe('fromPath / fromUpload', () => {
  it('reads a path, ~ included', async () => {
    fs.writeFileSync(path.join(home, 'a b.pdf'), makePdf(big));
    const p = await local.fromPath('~/a\\ b.pdf');
    expect(p).toMatchObject({ fileName: 'a b.pdf', title: 'A Study of Kernels' });
  });
  it('refuses missing files, folders, non-.pdf names and bad content', async () => {
    fs.writeFileSync(path.join(home, 'n.txt'), makePdf(big));
    fs.writeFileSync(path.join(home, 'fake.pdf'), 'hello');
    fs.mkdirSync(path.join(home, 'dir.pdf'));
    expect(await errOf(local.fromPath('~/nope.pdf'))).toMatchObject({ code: 'bad-ref' });
    expect(await errOf(local.fromPath('~/n.txt'))).toMatchObject({ message: 'That isn’t a PDF.' });
    expect(await errOf(local.fromPath('~/dir.pdf'))).toMatchObject({ message: 'That isn’t a PDF.' });
    expect(await errOf(local.fromPath('~/fake.pdf'))).toMatchObject({ message: 'That isn’t a PDF.' });
  });
  it('reads an upload and keeps only the base name', async () => {
    const p = await local.fromUpload('C:\\docs\\up.pdf', Buffer.from(makePdf(big)).toString('base64'));
    expect(p.fileName).toBe('up.pdf');
    expect(await errOf(local.fromUpload('a.pdf', Buffer.from('nope!').toString('base64')))).toMatchObject({ code: 'bad-ref' });
    expect(await errOf(local.fromUpload('a.pdf', 'A'.repeat(70_000_000)))).toMatchObject({ code: 'too-large' });
  });
});

describe('prompts for a file paper', () => {
  it('say it is a PDF the reader added, with no arXiv text', async () => {
    const { paperBlock, paperStartPrompt } = await import('@/lib/teacher/prompts');
    const p = await local.addLocalPaper(makePdf(big), 'k.pdf');
    const text = { source: null, pages: ['Body'] };
    expect(paperBlock(p, text)).toContain('k.pdf');
    expect(paperStartPrompt(p, text)).not.toMatch(/arxiv/i);
  });
});
