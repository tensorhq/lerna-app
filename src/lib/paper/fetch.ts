import type { Repo } from '@/lib/db/repo';
import type { Paper } from '@/lib/types';
import { paperKey, parseArxivRef, parseAtom, type ArxivMeta } from './arxiv';
import { extractPages } from './pages';
import { flattenLatex, unpackEprint } from './source';
import fs from 'node:fs';
import { pdfPath, readPaperText, writePaper } from './store';

export type PaperErrorCode = 'bad-ref' | 'not-found' | 'withdrawn' | 'offline' | 'too-large' | 'failed';

export class PaperError extends Error {
  constructor(public code: PaperErrorCode, message: string) {
    super(message);
    this.name = 'PaperError';
  }
}

export const MSG = {
  badRef: 'That doesn’t look like an arXiv link or ID.',
  notFound: 'arXiv has no paper with that ID.',
  withdrawn: 'That paper was withdrawn on arXiv.',
  offline: 'Couldn’t reach arXiv. Check your connection and try again.',
  tooLarge: 'That PDF is over 50 MB, too large to open.',
  failed: 'Couldn’t open that paper. Try again in a moment.',
};

const TIMEOUT_MS = 60_000;
export const MAX_PDF_BYTES = 52_428_800;

type Deps = { repo: Repo; fetch?: typeof fetch; timeoutMs?: number; maxPdfBytes?: number };

export function createPaperFetcher(deps: Deps): { get(ref: string): Promise<Paper> } {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  const maxBytes = deps.maxPdfBytes ?? MAX_PDF_BYTES;
  const { repo } = deps;

  // Per arXiv id: the same ref shares one promise; a different version of that id waits its turn.
  const tails = new Map<string, Promise<unknown>>();
  const shared = new Map<string, Promise<Paper>>();

  /** One request. Network failures, timeouts and aborts are 'offline'; the caller decides about statuses. */
  async function request(url: string): Promise<Response> {
    try {
      return await doFetch(url, { headers: { 'User-Agent': 'Lerna' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new PaperError('offline', MSG.offline);
    }
  }

  async function body(res: Response, cap: number): Promise<Uint8Array> {
    const len = Number(res.headers.get('content-length'));
    if (Number.isFinite(len) && len > cap) {
      void res.body?.cancel().catch(() => {});
      throw new PaperError('too-large', MSG.tooLarge);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      const reader = res.body?.getReader();
      if (!reader) return new Uint8Array(await res.arrayBuffer());
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > cap) {
          void reader.cancel().catch(() => {});
          throw new PaperError('too-large', MSG.tooLarge);
        }
        chunks.push(value);
      }
    } catch (err) {
      if (err instanceof PaperError) throw err;
      throw new PaperError('offline', MSG.offline);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.byteLength; }
    return out;
  }

  async function metaFor(idWithVersion: string): Promise<ArxivMeta> {
    const base = process.env.LERNA_ARXIV_BASE;
    const res = await request(`${base ?? 'https://export.arxiv.org'}/api/query?id_list=${idWithVersion}`);
    if (!res.ok) throw new PaperError('failed', MSG.failed);
    const meta = parseAtom(await res.text().catch(() => ''));
    if (!meta) throw new PaperError('not-found', MSG.notFound);
    return meta;
  }

  async function download(meta: ArxivMeta): Promise<Paper> {
    const base = process.env.LERNA_ARXIV_BASE ?? 'https://arxiv.org';
    const v = `${meta.arxivId}v${meta.version}`;
    const res = await request(`${base}/pdf/${v}`);
    if (res.status === 404) {
      throw meta.withdrawn ? new PaperError('withdrawn', MSG.withdrawn) : new PaperError('not-found', MSG.notFound);
    }
    if (!res.ok) throw new PaperError('failed', MSG.failed);
    const pdf = await body(res, maxBytes);

    // The LaTeX source is a bonus: any trouble here just means no source.
    let source: string | null = null;
    try {
      const er = await request(`${base}/e-print/${v}`);
      if (er.ok) {
        const un = unpackEprint(Buffer.from(await body(er, maxBytes)));
        if (un.kind === 'tex') source = flattenLatex(un.files);
      } else {
        void er.body?.cancel().catch(() => {});
      }
    } catch { /* no source */ }

    let pages: string[];
    try {
      pages = await extractPages(pdf);
    } catch {
      throw new PaperError('failed', MSG.failed);
    }
    const id = paperKey(meta.arxivId, meta.version);
    const { withdrawn: _w, ...fields } = meta;
    const m = { id, ...fields };
    try {
      writePaper(id, { pdf, source, meta: m, pages });
    } catch {
      throw new PaperError('failed', MSG.failed);
    }
    const paper: Paper = { ...m, hasSource: source !== null, pages: pages.length, fetchedAt: Date.now(), origin: 'arxiv', fileName: null };
    repo.putPaper(paper);
    return paper;
  }

  /** The stored row, only if its files are still on disk (otherwise it is re-downloaded). */
  function intact(p: Paper | null | undefined): Paper | null {
    if (!p) return null;
    return readPaperText(p.id) && fs.existsSync(pdfPath(p.id)) ? p : null;
  }

  async function run(arxivId: string, version: number | null): Promise<Paper> {
    let meta: ArxivMeta;
    try {
      meta = await metaFor(version === null ? arxivId : `${arxivId}v${version}`);
    } catch (err) {
      if (err instanceof PaperError && (err.code === 'offline' || err.code === 'failed') && version === null) {
        const stored = repo.latestStoredPaper(arxivId);
        if (stored) return stored;
      }
      throw err;
    }
    return intact(repo.getPaper(paperKey(meta.arxivId, meta.version))) ?? download(meta);
  }

  return {
    get(ref: string): Promise<Paper> {
      const parsed = parseArxivRef(ref);
      if (!parsed) return Promise.reject(new PaperError('bad-ref', MSG.badRef));
      const { arxivId, version } = parsed;
      if (version !== null) {
        const stored = intact(repo.getPaper(paperKey(arxivId, version)));
        if (stored) return Promise.resolve(stored);
      }
      const key = `${arxivId}v${version ?? ''}`;
      const inflight = shared.get(key);
      if (inflight) return inflight;
      const prior = tails.get(arxivId) ?? Promise.resolve();
      const p = prior.then(() => run(arxivId, version));
      const settled = p.catch(() => {});
      shared.set(key, p);
      tails.set(arxivId, settled);
      void settled.then(() => {
        shared.delete(key);
        if (tails.get(arxivId) === settled) tails.delete(arxivId);
      });
      return p;
    },
  };
}
