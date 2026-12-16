import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Repo } from '@/lib/db/repo';
import type { NotesService } from '@/lib/notes/service';
import type { Book } from '@/lib/types';
import { lernaHome } from '@/lib/paths';
import { lessonNotes, lessonPaperInfo, lessonRepoInfo } from '@/lib/notes/lessonNotes';
import { buildBook, bookSlug, glanceTitle, sectionKey, END_MATTER, GLANCE, type BookChapterInput } from './book';
import { compile } from './tectonic';

type Notes = Pick<NotesService, 'staleSteps' | 'updating' | 'extrasStale' | 'extrasUpdating' | 'requestExtras'>;

/** Where a failure happened, in words the book page can show. */
export type Where = { chapter: number; chapterTitle: string; sectionTitle: string };

export type ExportResult =
  /**
   * `missingEndMatter`: titles of chapters exported without current key ideas and review questions: none
   * yet, or an outdated set (still printed).
   */
  | { ok: true; pdf: string; missingEndMatter: string[] }
  | { ok: false; missing: true; line: string }
  | { ok: false; busy: true; line: string }
  | { ok: false; section: string | null; where: Where | null; line: string; missingEndMatter: string[] };

/** What a running export is doing: writing chapter end matter first, or compiling. */
export type ExportPhase = 'end-matter' | 'compiling';

/** Waiting for end matter stops after this long; the export goes ahead without what is still missing. */
const END_MATTER_WAIT_MS = 180_000;
const END_MATTER_POLL_MS = 1000;

/** "Export anyway" retries at most this many times, setting one more section's math as text each time. */
const MAX_RETRIES = 5;

export function bookDir(book: Book): string {
  return path.join(lernaHome(), 'books', bookSlug(book));
}

/** The book's chapters in order, from the same notes helper the book page uses. */
export function bookChapters(repo: Repo, notes: Notes, bid: string): BookChapterInput[] {
  return repo.listBookLessons(bid).map((lesson) => {
    const { sections, questions, numbers, gists } = lessonNotes(repo, notes, lesson);
    const e = repo.getExtras(lesson.id);
    const paper = lessonPaperInfo(repo, lesson.id);
    const codebase = paper ? null : lessonRepoInfo(repo, lesson.id);
    const info = paper ?? codebase;
    return {
      lessonId: lesson.id,
      title: lesson.title,
      sections,
      questions,
      numbers,
      gists,
      extras: e ? { keyIdeas: e.keyIdeas, review: e.review } : null,
      ...(info && { source: { kind: paper ? 'paper' as const : 'repo' as const, citation: info.citation, url: info.url, glance: info.glance ?? '' } }),
      createdAt: lesson.createdAt,
      updatedAt: lesson.updatedAt,
    };
  });
}

function writeFiles(dir: string, files: Record<string, string>): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, 'chapters'), { recursive: true, force: true });
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

/** Maps a marker from the log to its section. Tolerates a marker the log ran into the next line. */
function locate(chapters: BookChapterInput[], marker: string | null): { key: string; where: Where } | null {
  if (!marker) return null;
  let best: { key: string; where: Where } | null = null;
  chapters.forEach((c, i) => {
    const steps = [...(c.source ? [{ key: sectionKey(c.lessonId, GLANCE), title: glanceTitle(c.source.kind) }] : []),
      ...c.sections.map((s) => ({ key: sectionKey(c.lessonId, s.stepId), title: s.title })),
      { key: sectionKey(c.lessonId, END_MATTER), title: 'Key ideas and review questions' }];
    for (const s of steps) {
      if (marker.startsWith(s.key) && (!best || s.key.length > best.key.length)) {
        best = { key: s.key, where: { chapter: i + 1, chapterTitle: c.title, sectionTitle: s.title } };
      }
    }
  });
  return best;
}

const running = new Map<string, ExportPhase>();

/** The phase of the book's running export, or null when none is running. */
export function exportPhase(bid: string): ExportPhase | null {
  return running.get(bid) ?? null;
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Spec decision 6: asks for every chapter's stale end matter, then waits (polling, up to `waitMs`) while
 * any is being written. Returns the titles of chapters whose end matter is still not current (missing, or
 * an outdated one that the export prints as it is).
 */
async function awaitEndMatter(repo: Repo, notes: Notes, bid: string, o: { waitMs: number; pollMs: number; sleep: (ms: number) => Promise<void> }, onWait: () => void): Promise<string[]> {
  const lessons = repo.listBookLessons(bid);
  const pending = () => lessons.filter((l) => notes.extrasUpdating(l.id));
  for (const l of lessons) if (notes.extrasStale(l.id) || notes.extrasUpdating(l.id)) notes.requestExtras(l.id);
  if (pending().length) onWait();
  for (let waited = 0; pending().length && waited < o.waitMs; waited += o.pollMs) await o.sleep(o.pollMs);
  return lessons.filter((l) => notes.extrasStale(l.id)).map((l) => l.title);
}
/**
 * Writes the book's LaTeX to `lernaHome()/books/<slug>/` and compiles it. First waits for any chapter
 * end matter still being written (see awaitEndMatter); chapters still without it are listed in
 * `missingEndMatter`. With `anyway`, a failing section's math is set as text and the compile retried, up
 * to MAX_RETRIES times. Returns null for an unknown book.
 */
export async function exportBook(deps: {
  repo: Repo; notes: Notes; bid: string; linkBase: string; anyway: boolean; tectonic: string | null;
  waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void>;
}): Promise<ExportResult | null> {
  const { repo, notes, bid, linkBase, anyway, tectonic } = deps;
  const wait = { waitMs: deps.waitMs ?? END_MATTER_WAIT_MS, pollMs: deps.pollMs ?? END_MATTER_POLL_MS, sleep: deps.sleep ?? delay };
  const book = repo.getBook(bid);
  if (!book) return null;
  if (!tectonic) {
    return { ok: false, missing: true, line: 'Tectonic isn’t installed. Install it with `brew install tectonic`, then export again.' };
  }
  if (running.has(bid)) return { ok: false, busy: true, line: 'This book is already being exported.' };
  running.set(bid, 'compiling');
  try {
    const missingEndMatter = await awaitEndMatter(repo, notes, bid, wait, () => running.set(bid, 'end-matter'));
    running.set(bid, 'compiling');
    const chapters = bookChapters(repo, notes, bid);
    const dir = bookDir(book);
    const asText = new Set<string>();
    for (let attempt = 0; ; attempt++) {
      writeFiles(dir, buildBook(book, chapters, { linkBase, asText }).files);
      const r = await compile(dir, tectonic);
      if (r.ok) return { ok: true, pdf: r.pdf, missingEndMatter };
      const at = locate(chapters, r.section);
      const failed = { ok: false as const, section: at?.key ?? r.section, where: at?.where ?? null, line: r.line, missingEndMatter };
      if (!anyway || !at || asText.has(at.key) || attempt >= MAX_RETRIES) return failed;
      asText.add(at.key);
    }
  } finally {
    running.delete(bid);
  }
}

export type OpenWhat = 'pdf' | 'folder' | 'tex';

export type OpenExec = (args: string[]) => Promise<void>;

const openExec: OpenExec = (args) =>
  new Promise((resolve, reject) => execFile('open', args, (err) => (err ? reject(err) : resolve())));

/**
 * Opens a book's PDF (`what: 'pdf'`) or reveals a file in Finder: `'folder'` reveals the PDF (the
 * `.tex` when there is no PDF), `'tex'` reveals `book.tex` (after a failed export). Paths come only
 * from the book's own folder, never from the client.
 */
export async function openBookFile(deps: {
  repo: Repo; bid: string; what: OpenWhat; exec?: OpenExec; platform?: NodeJS.Platform;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { repo, bid, what, exec = openExec, platform = process.platform } = deps;
  if (what !== 'pdf' && what !== 'folder' && what !== 'tex') return { status: 400, body: { error: "what must be 'pdf', 'folder' or 'tex'" } };
  const book = repo.getBook(bid);
  if (!book) return { status: 404, body: { error: 'not found' } };
  if (platform !== 'darwin') return { status: 501, body: { error: 'Opening files is only supported on macOS.' } };
  const dir = bookDir(book);
  const pdf = path.join(dir, 'book.pdf');
  const tex = path.join(dir, 'book.tex');
  let args: string[];
  if (what === 'pdf') {
    if (!fs.existsSync(pdf)) return { status: 404, body: { error: 'This book hasn’t been exported yet.' } };
    args = [pdf];
  } else {
    const target = what === 'folder' && fs.existsSync(pdf) ? pdf : fs.existsSync(tex) ? tex : null;
    if (!target) return { status: 404, body: { error: 'This book hasn’t been exported yet.' } };
    args = ['-R', target];
  }
  try {
    await exec(args);
    return { status: 200, body: { ok: true } };
  } catch (err) {
    return { status: 500, body: { error: err instanceof Error ? err.message : String(err) } };
  }
}
