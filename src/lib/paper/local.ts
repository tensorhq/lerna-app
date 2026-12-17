import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Repo } from '@/lib/db/repo';
import type { Paper, PaperMeta } from '@/lib/types';
import { normalizePath } from '@/lib/files/paths';
import { MAX_PDF_BYTES, MSG, PaperError } from './fetch';
import { extractPages, openPdf } from './pages';
import { pdfPath, readPaperText, writePaper } from './store';

const NOT_PDF = 'That isn’t a PDF.';
const NO_FILE = 'Couldn’t find that file.';
const isPdf = (b: Uint8Array) => b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF

const stem = (name: string) => name.replace(/\.[^./\\]{1,5}$/, '');

/** Metadata titles that are not real ones: a file name, "Untitled", "Microsoft Word - …". */
function looksReal(title: string, fileName: string): boolean {
  const t = title.trim();
  if (t.length < 4 || t.length > 300) return false;
  if (/^untitled/i.test(t) || /^microsoft (word|powerpoint|excel)\b/i.test(t)) return false;
  if (/\.(pdf|docx?|tex|dvi|pptx?|indd|rtf|txt)$/i.test(t)) return false;
  const lower = t.toLowerCase();
  return lower !== fileName.toLowerCase() && lower !== stem(fileName).toLowerCase();
}

function splitAuthors(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return raw.split(/\s*(?:;|,|\band\b|&)\s*/i).map((s) => s.trim()).filter(Boolean);
}

/** Year of a PDF date string `D:YYYYMMDD…`, or ''. */
function yearOf(raw: unknown): string {
  const m = typeof raw === 'string' ? raw.match(/^D:(\d{4})/) : null;
  return m ? m[1] : '';
}

/** The text line of page 1 with the largest font height ('' if there is none). */
async function biggestLine(page: { getTextContent(): Promise<{ items: unknown[] }> }): Promise<string> {
  type Item = { str: string; height: number; transform: number[] };
  const items = (await page.getTextContent()).items.filter(
    (it): it is Item => !!it && typeof (it as Item).str === 'string' && Array.isArray((it as Item).transform),
  ).filter((it) => it.str.trim() !== '');
  if (!items.length) return '';
  const top = items.reduce((a, b) => (b.height > a.height ? b : a));
  const y = top.transform[5];
  return items
    .filter((it) => Math.abs(it.transform[5] - y) < 1)
    .sort((a, b) => a.transform[4] - b.transform[4])
    .map((it) => it.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function readMeta(pdf: Uint8Array, fileName: string): Promise<Pick<PaperMeta, 'title' | 'authors' | 'published'>> {
  let info: Record<string, unknown> = {};
  let line = '';
  const task = await openPdf(pdf);
  try {
    const doc = await task.promise;
    info = ((await doc.getMetadata().catch(() => null))?.info ?? {}) as Record<string, unknown>;
    if (!(typeof info.Title === 'string' && looksReal(info.Title, fileName))) {
      line = await biggestLine(await doc.getPage(1)).catch(() => '');
    }
  } finally {
    await task.destroy();
  }
  const metaTitle = typeof info.Title === 'string' && looksReal(info.Title, fileName) ? info.Title.trim() : '';
  const title = metaTitle || (line.length >= 4 && line.length <= 300 ? line : '') || stem(fileName);
  return { title, authors: splitAuthors(info.Author), published: yearOf(info.CreationDate) };
}

export function createLocalPapers(deps: { repo: Repo; home?: string }) {
  const { repo } = deps;

  /** Adds a paper from PDF bytes. The same bytes are the same paper (id file-<12 hex of sha256>). */
  async function addLocalPaper(pdf: Uint8Array, fileName: string): Promise<Paper> {
    if (pdf.byteLength > MAX_PDF_BYTES) throw new PaperError('too-large', MSG.tooLarge);
    if (!isPdf(pdf)) throw new PaperError('bad-ref', NOT_PDF);
    const id = `file-${crypto.createHash('sha256').update(pdf).digest('hex').slice(0, 12)}`;
    const stored = repo.getPaper(id);
    if (stored && readPaperText(id) && fs.existsSync(pdfPath(id))) return stored;

    let pages: string[];
    let meta: Pick<PaperMeta, 'title' | 'authors' | 'published'>;
    try {
      pages = await extractPages(pdf);
      meta = await readMeta(pdf, fileName);
    } catch {
      throw new PaperError('bad-ref', NOT_PDF);
    }
    const m: PaperMeta = { id, arxivId: '', version: 0, ...meta, abstract: '', url: '' };
    try {
      writePaper(id, { pdf, source: null, meta: m, pages });
    } catch {
      throw new PaperError('failed', MSG.failed);
    }
    const paper: Paper = { ...m, hasSource: false, pages: pages.length, fetchedAt: Date.now(), origin: 'file', fileName };
    repo.putPaper(paper);
    return paper;
  }

  return {
    addLocalPaper,
    /** A PDF the reader pasted the path of: a regular file ending .pdf, read on this Mac. */
    async fromPath(raw: string): Promise<Paper> {
      const p = normalizePath(raw, deps.home ?? os.homedir());
      let st: fs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        throw new PaperError('bad-ref', NO_FILE);
      }
      if (!st.isFile() || !/\.pdf$/i.test(p)) throw new PaperError('bad-ref', NOT_PDF);
      if (st.size > MAX_PDF_BYTES) throw new PaperError('too-large', MSG.tooLarge);
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(p);
      } catch {
        throw new PaperError('bad-ref', NO_FILE);
      }
      return addLocalPaper(new Uint8Array(bytes), path.basename(p));
    },
    /** A PDF dropped in the browser build, as base64. */
    async fromUpload(name: string, data: string): Promise<Paper> {
      if (Math.floor((data.length * 3) / 4) > MAX_PDF_BYTES + 3) throw new PaperError('too-large', MSG.tooLarge);
      const bytes = new Uint8Array(Buffer.from(data, 'base64'));
      return addLocalPaper(bytes, path.basename(name.replace(/\\/g, '/')) || 'paper.pdf');
    },
  };
}
