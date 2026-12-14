import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import { bookDir, exportBook, exportPhase, openBookFile } from '@/lib/export/exportBook';
import { GET as exportPhaseRoute, POST as exportRoute } from '@/app/api/books/[bid]/export/route';

const FAKE = path.resolve(import.meta.dirname, '../fixtures/fake-tectonic.mjs');
const notes = { staleSteps: () => [], updating: () => [], extrasStale: () => false, extrasUpdating: () => false, requestExtras: () => {} };
const g = globalThis as unknown as { __lerna?: unknown };
const saved = { ...process.env };
beforeEach(() => { process.env.LERNA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-home-')); });
afterEach(() => { process.env = { ...saved }; delete g.__lerna; });

/** A book with two chapters; `bad` lists the steps whose notes hold a macro the fake Tectonic rejects. */
function setup(bad: string[] = []): { repo: Repo; bid: string } {
  const repo = createRepo(openDb(':memory:'));
  const bk = repo.createBook('Calculus: Basics');
  for (const [title, steps] of [['Limits', ['a', 'b']], ['Derivatives', ['c']]] as const) {
    const l = repo.createLesson(title, bk.id);
    repo.updateLesson(l.id, { outline: steps.map((id) => ({ id, title: `Step ${id}`, done: true })), currentStep: 0 });
    for (const s of steps) {
      const sq = repo.createSideQuestion(l.id, { messageId: 'm', exact: 'e', prefix: '', suffix: '' }, `Why ${s}?`);
      repo.updateSideQuestion(sq.id, { gist: `gist ${s}` });
      const body = bad.includes(s) ? `Oops $\\undefinedmacro$ {{side:${sq.id}}}` : `Fine $x^2$ {{side:${sq.id}}}`;
      repo.putNote({ lessonId: l.id, stepId: s, body, margins: {}, status: 'draft', basedOn: 'h', generation: 1 }, 0);
    }
  }
  return { repo, bid: bk.id };
}

describe('exportBook', () => {
  it('writes the book under lernaHome()/books/<slug> and compiles it', async () => {
    const { repo, bid } = setup();
    const r = await exportBook({ repo, notes, bid, linkBase: 'lerna://', anyway: false, tectonic: FAKE });
    const dir = bookDir(repo.getBook(bid)!);
    expect(dir.startsWith(path.join(process.env.LERNA_HOME!, 'books', 'calculus-basics-'))).toBe(true);
    expect(r).toEqual({ ok: true, pdf: path.join(dir, 'book.pdf'), missingEndMatter: [] });
    const c1 = fs.readFileSync(path.join(dir, 'chapters/1.tex'), 'utf8');
    expect(c1).toContain('\\chapter{Limits}');
    expect(c1).toContain('Q: Why a?\\\\{} gist a');
  });

  it('reports the failing chapter and section', async () => {
    const { repo, bid } = setup(['b']);
    const r = await exportBook({ repo, notes, bid, linkBase: 'lerna://', anyway: false, tectonic: FAKE });
    expect(r).toMatchObject({ ok: false, line: 'Undefined control sequence.',
      where: { chapter: 1, chapterTitle: 'Limits', sectionTitle: 'Step b' } });
    expect(fs.existsSync(path.join(bookDir(repo.getBook(bid)!), 'book.tex'))).toBe(true);
  });

  it('anyway turns each failing section’s math into text and retries', async () => {
    const { repo, bid } = setup(['b', 'c']);
    const r = await exportBook({ repo, notes, bid, linkBase: 'lerna://', anyway: true, tectonic: FAKE });
    expect(r!.ok).toBe(true);
    const dir = bookDir(repo.getBook(bid)!);
    expect(fs.readFileSync(path.join(dir, 'chapters/2.tex'), 'utf8')).toContain('\\texttt{\\textbackslash{}undefinedmacro}');
    expect(fs.readFileSync(path.join(dir, 'chapters/1.tex'), 'utf8')).toContain('Fine $x^2$');
  });

  it('anyway gives up after 5 retries', async () => {
    const { repo, bid } = setup(['a', 'b', 'c']);
    // Six bad sections: the first compile and all five retries each fail on a new one.
    for (let i = 0; i < 3; i++) {
      const l = repo.createLesson(`Extra ${i}`, bid);
      repo.updateLesson(l.id, { outline: [{ id: `x${i}`, title: `X${i}`, done: true }], currentStep: 0 });
      repo.putNote({ lessonId: l.id, stepId: `x${i}`, body: '$\\undefinedmacro$', margins: {}, status: 'draft', basedOn: 'h', generation: 1 }, 0);
    }
    const r = await exportBook({ repo, notes, bid, linkBase: 'lerna://', anyway: true, tectonic: FAKE });
    expect(r).toMatchObject({ ok: false, where: { chapter: 5, sectionTitle: 'X2' } });
  });

  it('says how to install Tectonic when it is missing', async () => {
    const { repo, bid } = setup();
    const r = await exportBook({ repo, notes, bid, linkBase: 'lerna://', anyway: false, tectonic: null });
    expect(r).toMatchObject({ ok: false, missing: true });
    if (!r!.ok) expect(r!.line).toContain('brew install tectonic');
  });
});

describe('exportBook waits for pending end matter (spec decision 6)', () => {
  /** A fake notes service: `pending` lessons get their end matter after `polls` polls; `fails` never do. */
  function fakeNotes(repo: Repo, opts: { stale: string[]; fails?: string[]; polls?: number }) {
    const stale = new Set(opts.stale);
    const writing = new Set<string>();
    const requested: string[] = [];
    let n = 0;
    const tick = () => {
      n++;
      if (n < (opts.polls ?? 2)) return;
      for (const id of [...writing]) {
        writing.delete(id);
        if (opts.fails?.includes(id)) continue;
        stale.delete(id);
        repo.putExtras({ lessonId: id, keyIdeas: `ideas ${id}`, review: 'r', basedOn: 'h' }, repo.getExtras(id)?.generation ?? 0);
      }
    };
    return {
      requested,
      notes: {
        staleSteps: () => [], updating: () => [],
        extrasStale: (id: string) => stale.has(id),
        extrasUpdating: (id: string) => writing.has(id),
        requestExtras: (id: string) => { requested.push(id); if (stale.has(id)) writing.add(id); },
      },
      sleep: async () => { tick(); },
    };
  }

  it('requests stale end matter, waits for it, and lists the chapters still missing it', async () => {
    const { repo, bid } = setup();
    const [limits, derivs] = repo.listBookLessons(bid);
    const f = fakeNotes(repo, { stale: [limits.id, derivs.id], fails: [derivs.id] });
    const phases: (string | null)[] = [];
    const sleep = async () => { phases.push(exportPhase(bid)); await f.sleep(); };
    const r = await exportBook({ repo, notes: f.notes, bid, linkBase: 'lerna://', anyway: false, tectonic: FAKE, sleep, pollMs: 1 });
    expect(f.requested.sort()).toEqual([limits.id, derivs.id].sort());
    expect(phases[0]).toBe('end-matter');
    expect(r).toMatchObject({ ok: true, missingEndMatter: ['Derivatives'] });
    expect(fs.readFileSync(path.join(bookDir(repo.getBook(bid)!), 'chapters/1.tex'), 'utf8')).toContain(`ideas ${limits.id}`);
    expect(exportPhase(bid)).toBeNull();
  });

  it('gives up waiting after the cap and exports anyway', async () => {
    const { repo, bid } = setup();
    const [limits] = repo.listBookLessons(bid);
    const f = fakeNotes(repo, { stale: [limits.id], polls: 1e9 });
    let slept = 0;
    const r = await exportBook({ repo, notes: f.notes, bid, linkBase: 'lerna://', anyway: false, tectonic: FAKE,
      sleep: async () => { slept++; }, pollMs: 1000, waitMs: 5000 });
    expect(slept).toBe(5);
    expect(r).toMatchObject({ ok: true, missingEndMatter: ['Limits'] });
  });

  it('does not wait when nothing is pending', async () => {
    const { repo, bid } = setup();
    let slept = 0;
    const r = await exportBook({ repo, notes, bid, linkBase: 'lerna://', anyway: false, tectonic: FAKE, sleep: async () => { slept++; } });
    expect(slept).toBe(0);
    expect(r).toMatchObject({ ok: true, missingEndMatter: [] });
  });
});

describe('POST /api/books/[bid]/export', () => {
  it('uses the request host for links outside the desktop app; 404 for an unknown book', async () => {
    const { repo, bid } = setup();
    g.__lerna = { repo, notes };
    process.env.LERNA_TECTONIC = FAKE;
    delete process.env.LERNA_DESKTOP;
    const req = (b: string) => new Request(`http://127.0.0.1:4123/api/books/${b}/export`, {
      method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1:4123' }, body: '{}',
    });
    const res = await exportRoute(req(bid), { params: Promise.resolve({ bid }) });
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    const c1 = fs.readFileSync(path.join(bookDir(repo.getBook(bid)!), 'chapters/1.tex'), 'utf8');
    expect(c1).toMatch(/\\href\{http:\/\/127\.0\.0\.1:4123\/lessons\/[^?]+\?step=a\}/);
    expect((await exportRoute(req('nope'), { params: Promise.resolve({ bid: 'nope' }) })).status).toBe(404);
  });

  it('GET reports the running export’s phase (null when idle)', async () => {
    const res = await exportPhaseRoute(new Request('http://127.0.0.1/x'), { params: Promise.resolve({ bid: 'b' }) });
    expect(await res.json()).toEqual({ phase: null });
  });
});

describe('openBookFile', () => {
  it('opens the pdf or reveals it; only paths inside the book folder', async () => {
    const { repo, bid } = setup();
    const calls: string[][] = [];
    const exec = async (args: string[]) => { calls.push(args); };
    const dir = bookDir(repo.getBook(bid)!);
    expect((await openBookFile({ repo, bid, what: 'pdf', exec, platform: 'darwin' })).status).toBe(404);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'book.tex'), '');
    expect((await openBookFile({ repo, bid, what: 'folder', exec, platform: 'darwin' })).status).toBe(200);
    fs.writeFileSync(path.join(dir, 'book.pdf'), '');
    expect((await openBookFile({ repo, bid, what: 'pdf', exec, platform: 'darwin' })).status).toBe(200);
    expect((await openBookFile({ repo, bid, what: 'folder', exec, platform: 'darwin' })).status).toBe(200);
    expect((await openBookFile({ repo, bid, what: 'tex', exec, platform: 'darwin' })).status).toBe(200);
    expect(calls).toEqual([['-R', path.join(dir, 'book.tex')], [path.join(dir, 'book.pdf')], ['-R', path.join(dir, 'book.pdf')],
      ['-R', path.join(dir, 'book.tex')]]);
    expect((await openBookFile({ repo, bid, what: 'bogus' as 'pdf', exec, platform: 'darwin' })).status).toBe(400);
    expect((await openBookFile({ repo, bid: 'nope', what: 'pdf', exec, platform: 'darwin' })).status).toBe(404);
    expect((await openBookFile({ repo, bid, what: 'pdf', exec, platform: 'linux' })).status).toBe(501);
    expect(calls).toHaveLength(4);
  });
});
