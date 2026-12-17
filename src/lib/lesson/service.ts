import fs from 'node:fs';
import path from 'node:path';
import type { Repo } from '@/lib/db/repo';
import type { ClaudeRunner } from '@/lib/claude/runner';
import type { ClaudeEvent, Denial } from '@/lib/claude/stream';
import { collectChanges, collectDenied, runWithSession } from '@/lib/claude/session';
import { isSecretPath, type RunOpts } from '@/lib/claude/args';
import { PAPER_MAX_STEPS, PAPER_SYSTEM, REPO_SYSTEM, TEACHER_SYSTEM, foldersNote, lessonContext, outlineAgainPrompt, outlinePrompt, paperOutlineAgainPrompt, paperStartPrompt, repoOutlineAgainPrompt, repoStartPrompt } from '@/lib/teacher/prompts';
import { extractStepDone, newStepId, parseOutline } from '@/lib/teacher/outline';
import { segmentReply } from '@/lib/notes/segments';
import { detach } from '@/lib/detach';
import { buildSideBlock } from '@/lib/teacher/sideBlock';
import { unreportedCodeRuns } from '@/lib/run/codeRuns';
import { readPaperText } from '@/lib/paper/store';
import type { Folder, Lesson, Message, OutlineStep, Paper, Repo as RepoInfo } from '@/lib/types';

export class BusyError extends Error {
  constructor() { super('A turn is already running for this lesson'); this.name = 'BusyError'; }
}
export class NotFoundError extends Error {
  constructor(what = 'Lesson') { super(`${what} not found`); this.name = 'NotFoundError'; }
}

/** Renders prior turns for a session rebuild. User turns use what the model actually received. */
export function renderTranscript(messages: Message[]): string {
  const body = messages
    .map((m) => (m.role === 'user' ? `[Student]\n${m.sentContent ?? m.content}` : `[Teacher]\n${m.content}`))
    .join('\n\n');
  return `<prior_lesson>\n${body}\n</prior_lesson>\n\n`;
}

/** A fresh outline from the teacher's step titles, each step with a new stable id. */
const newOutline = (titles: string[]): OutlineStep[] => titles.map((title) => ({ id: newStepId(), title, done: false }));

/** A plan edit: steps keep the ids they come with; new steps have none yet. */
export type OutlineInput = { id?: string; title: string; done: boolean }[];

/**
 * The run options for a lesson's code folders: every attached folder is readable, the writable ones
 * editable. Nothing when it has none, so such lessons run exactly as before. Only lesson turns and side
 * questions use this; notes, end matter and gists never read files.
 */
export function folderOpts(folders: Folder[]): Pick<RunOpts, 'readDirs' | 'writeDirs'> {
  if (!folders.length) return {};
  const writeDirs = folders.filter((f) => f.writable).map((f) => f.path);
  return { readDirs: folders.map((f) => f.path), ...(writeDirs.length ? { writeDirs } : {}) };
}

/** The system prompt for every Claude run of a lesson: paper coaching for a paper lesson, the repo guide for a repo lesson. */
export function systemFor(repo: Repo, lessonId: string): string {
  if (repo.lessonRepo(lessonId)) return REPO_SYSTEM;
  return repo.lessonPaper(lessonId) ? PAPER_SYSTEM : TEACHER_SYSTEM;
}

/** What a lesson's runs may read besides its folders (see runSetup). */
export type LessonFilesDeps = {
  /** Readies the lesson's files on the run machine: their folder (null without files) and the system block listing them. May drop the lesson's sessions. */
  prepareFiles?: (lessonId: string) => Promise<{ readDir: string | null; system: string }>;
  /** The folder of a paper from a PDF on the run machine; null when the run machine has no copy (SSH). */
  paperDir?: (paperId: string) => string | null;
};

/**
 * The system prompt and folders for a lesson turn or side question run: the lesson's folders, plus the
 * files folder and a PDF paper's folder, which are only ever readable. Awaits prepareFiles, which may drop
 * the lesson's sessions, so read the session id to resume only after this.
 */
export async function runSetup(repo: Repo, lessonId: string, folders: Folder[], deps: LessonFilesDeps):
  Promise<{ system: string; dirs: Pick<RunOpts, 'readDirs' | 'writeDirs'> }> {
  const files = deps.prepareFiles ? await deps.prepareFiles(lessonId) : { readDir: null, system: '' };
  const paper = repo.lessonPaper(lessonId);
  const paperFolder = paper?.origin === 'file' ? deps.paperDir?.(paper.id) ?? null : null;
  const dirs = folderOpts(folders);
  const extra = [files.readDir, paperFolder].filter((d): d is string => !!d && !dirs.readDirs?.includes(d));
  return {
    system: systemFor(repo, lessonId) + files.system,
    dirs: extra.length ? { ...dirs, readDirs: [...(dirs.readDirs ?? []), ...extra] } : dirs,
  };
}

/**
 * The refused paths a reader may be offered to allow: absolute ones, each once, never a secret (they'd be
 * refused anyway), and only those `canOffer` accepts (see the lesson service's deps).
 */
export function offerablePaths(denials: Denial[], canOffer: (d: Denial) => boolean): string[] {
  const out: string[] = [];
  for (const d of denials) {
    const p = d.path;
    if (!path.isAbsolute(p) || out.includes(p) || isSecretPath(p)) continue;
    if (canOffer(d)) out.push(p);
  }
  return out;
}

const real = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
const inside = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/**
 * Whether a refused path is already covered: the original of a lesson file (its copy is what the run reads),
 * or inside a folder the run may read (attached folders and the files folder).
 */
export function alreadyAllowed(p: string, files: { sourcePath: string | null }[], readDirs: string[]): boolean {
  const rp = real(p);
  if (files.some((f) => f.sourcePath && (f.sourcePath === p || real(f.sourcePath) === rp))) return true;
  return readDirs.some((d) => inside(p, d) || inside(rp, real(d)));
}

/**
 * Which refused reads may be offered, by where the run was. Locally: what exists on this Mac. Over SSH
 * (Ruling R10): only a refused Grep/Glob `path`, a folder that Allow attaches through the usual folder checks
 * on the server; never a Read, whose server file Allow can't add (it would read this Mac's path, or fail).
 */
export const refusedReadOffer = (ssh: boolean) => (d: Denial): boolean => (ssh ? d.tool !== 'Read' : fs.existsSync(d.path));

type PaperText = { source: string | null; pages: string[] };

export class NothingToRetryError extends Error {
  constructor() { super('The last message already has a reply'); this.name = 'NothingToRetryError'; }
}

export function createLessonService(deps: {
  repo: Repo;
  runner: ClaudeRunner;
  /** Called (non-blocking) at the start of each turn; the server uses it to regenerate missing gists. */
  onTurn?: (lessonId: string) => void;
  /** Called after a turn's reply is stored; the server uses it to request a notes update. */
  onTurnDone?: (lessonId: string) => void;
  /** Reads a paper's text from disk; tests inject a fake. */
  paperText?: (paperId: string) => PaperText | null;
  /** The "I added …" line for the next turn and the last note it covers (the files service). */
  takeNoteLine?: (lessonId: string) => { line: string; upTo: number } | null;
  /** Whether a refused read may be offered to the reader (see refusedReadOffer); default: as for local runs. */
  canOffer?: (d: Denial) => boolean;
} & LessonFilesDeps) {
  const { repo, runner, onTurn, onTurnDone } = deps;
  const canOffer = deps.canOffer ?? refusedReadOffer(false);
  const paperText = deps.paperText ?? readPaperText;
  const running = new Map<string, true>();

  const lock = (id: string) => {
    if (running.has(id)) throw new BusyError();
    running.set(id, true);
    return () => { running.delete(id); };
  };

  const begin = (title: string, shown: string, prompt: string, paper: Paper | null, ghRepo: RepoInfo | null, bookId: string | undefined, folders: Folder[]) => {
    const book = bookId === undefined ? repo.lastBook() : repo.getBook(bookId);
    if (!book) throw new NotFoundError('Book');
    const lesson = repo.createLesson(title, book.id);
    repo.setSetting('last_book', book.id);
    for (const f of folders) repo.addFolder(lesson.id, f.path, f.writable);
    if (paper) repo.setLessonPaper(lesson.id, paper.id);
    if (ghRepo) repo.setLessonRepo(lesson.id, ghRepo);
    const release = lock(lesson.id);
    repo.addMessage(lesson.id, 'user', shown, prompt);
    const changed: string[] = [];
    const source = collectChanges(collectDenied((async function* () {
      // A new lesson normally has no files yet; prepared anyway, like every turn.
      const { system, dirs } = await runSetup(repo, lesson.id, folders, deps);
      yield* runWithSession(runner, { prompt, resume: null, appendSystemPrompt: system, tools: 'web', ...dirs }, () => '');
    })(), []), changed);
    const maxSteps = paper || ghRepo ? PAPER_MAX_STEPS : undefined;
    const events = detach(source, (done) => {
      const parsed = parseOutline(done.text, maxSteps);
      if (parsed) {
        repo.addMessage(lesson.id, 'teacher', parsed.intro, undefined, null, changed);
        repo.updateLesson(lesson.id, {
          outline: newOutline(parsed.steps),
          currentStep: 0,
          ...(done.sessionId ? { claudeSessionId: done.sessionId } : {}),
        });
        return { ...done, text: parsed.intro };
      }
      repo.addMessage(lesson.id, 'teacher', done.text, undefined, null, changed);
      if (done.sessionId) repo.updateLesson(lesson.id, { claudeSessionId: done.sessionId });
      return done;
    }, release);
    return { lesson, events };
  };

  return {
    /** True while a lesson run (start or turn) is in flight for this lesson. */
    isBusy(lessonId: string): boolean {
      return running.has(lessonId);
    },

    /**
     * Starts a lesson as the last chapter of `bookId`, else of the last book used (Journal if none or
     * gone), and remembers that book as `last_book`. An unknown `bookId` throws NotFoundError('Book').
     * `folders` (already validated, real paths) are attached before the first run.
     */
    startLesson(rawTopic: string, bookId?: string, folders: Folder[] = []): { lesson: Lesson; events: AsyncIterable<ClaudeEvent> } {
      const topic = rawTopic.trim();
      return begin(topic.slice(0, 80), topic, foldersNote(folders) + outlinePrompt(topic), null, null, bookId, folders);
    },

    /** Starts a lesson on a stored paper: the first prompt carries the paper. Same book and folder rules as startLesson. */
    startPaperLesson(paperId: string, bookId?: string, folders: Folder[] = []): { lesson: Lesson; events: AsyncIterable<ClaudeEvent> } {
      const paper = repo.getPaper(paperId);
      if (!paper) throw new NotFoundError('Paper');
      const text = paperText(paperId);
      if (!text) throw new NotFoundError('Paper');
      return begin(paper.title.slice(0, 200), `Read \u201c${paper.title}\u201d`, foldersNote(folders) + paperStartPrompt(paper, text), paper, null, bookId, folders);
    },

    /**
     * Starts a lesson on a cloned repository: the first prompt carries its details, file tree and README
     * (read by the caller, since reading them is async). Same book and folder rules as startLesson.
     */
    startRepoLesson(r: RepoInfo, ctx: { files: string[]; readme: string | null }, bookId?: string, folders: Folder[] = []): { lesson: Lesson; events: AsyncIterable<ClaudeEvent> } {
      const name = `${r.owner}/${r.name}${r.subpath ? `/${r.subpath}` : ''}`;
      // The clone is a read-only folder of the lesson, so Claude can read it from the first run.
      const all = [...folders.filter((f) => f.path !== r.dir), { path: r.dir, writable: false }];
      return begin(name.slice(0, 200), `Read \u201c${name}\u201d`, foldersNote(all) + repoStartPrompt(r, ctx.files, ctx.readme), null, r, bookId, all);
    },

    /**
     * Sends a student turn. With `retry`, the last message (a student turn that got no reply: a failed
     * start or turn) is sent again instead of adding a new one; `text` is then ignored.
     */
    sendTurn(lessonId: string, text: string, opts: { retry?: boolean } = {}): AsyncIterable<ClaudeEvent> {
      const lesson = repo.getLesson(lessonId);
      if (!lesson) throw new NotFoundError();
      const release = lock(lessonId);
      try {
        let previous = repo.listMessages(lessonId);
        const last = previous.at(-1);
        const retried = opts.retry ? (last?.role === 'user' ? last : null) : undefined;
        if (retried === null) throw new NothingToRetryError();
        if (retried) { previous = previous.slice(0, -1); text = retried.content; }
        // Files added or removed since the last turn: one line before the text (a retry resends its own).
        const fileNote = retried ? null : deps.takeNoteLine?.(lessonId) ?? null;
        if (fileNote) text = `${fileNote.line}\n\n${text}`;
        try { onTurn?.(lessonId); } catch (err) { console.error('[lesson] onTurn failed', err); }

        const { block, updates } = buildSideBlock(repo.listSideQuestions(lessonId));
        const runs = unreportedCodeRuns(repo, lessonId);
        // No outline yet (the start reply had none, or the start failed): ask for it again.
        const needOutline = lesson.outline.length === 0;
        const topic = [...previous, ...(retried ? [retried] : [])].find((m) => m.role === 'user')?.content ?? lesson.title;
        const folders = repo.usableFolders(lessonId);
        const note = foldersNote(folders);
        const paper = repo.lessonPaper(lessonId);
        const ghRepo = repo.lessonRepo(lessonId);
        let startPrompt = '';
        if (needOutline && previous.length === 0) { // retrying the start itself
          // A repo's tree and README are read asynchronously at the start, so a retry resends what the start sent.
          if (ghRepo && retried?.sentContent?.includes('<repo ')) startPrompt = retried.sentContent.slice(retried.sentContent.indexOf('<repo '));
          else if (paper) {
            const pt = paperText(paper.id);
            if (!pt) throw new NotFoundError('Paper');
            startPrompt = paperStartPrompt(paper, pt);
          } else startPrompt = outlinePrompt(topic);
        }
        const again = ghRepo ? repoOutlineAgainPrompt(ghRepo) : paper ? paperOutlineAgainPrompt(paper) : outlineAgainPrompt(topic);
        const sentContent = startPrompt
          ? note + startPrompt
          : (needOutline ? again : lessonContext(lesson)) + note + block + runs.block + text;
        if (retried) repo.setSentContent(retried.id, sentContent);
        else repo.addMessage(lessonId, 'user', text, sentContent);
        if (fileNote) repo.clearFileNotes(lessonId, fileNote.upTo);
        const changed: string[] = [];
        const denied: Denial[] = [];
        let setup: Awaited<ReturnType<typeof runSetup>> = { system: '', dirs: {} };
        const source = collectChanges(collectDenied((async function* () {
          const { system, dirs } = setup = await runSetup(repo, lessonId, folders, deps);
          // Read after runSetup: preparing the files may have dropped the session.
          const resume = repo.getLesson(lessonId)?.claudeSessionId ?? null;
          // No session (the start failed before one existed, or it was dropped): seed the history so the teacher has it.
          const seed = !resume && previous.length ? renderTranscript(previous) : '';
          yield* runWithSession(
            runner,
            { prompt: seed + sentContent, resume, appendSystemPrompt: system, tools: 'web', ...dirs },
            () => renderTranscript(previous),
          );
        })(), denied), changed);
        return detach(source, (done) => {
          const { clean, markers } = extractStepDone(done.text);
          // Markers and segments refer to the plan this turn was sent with (setOutline is refused meanwhile).
          let { segments, outline } = segmentReply(clean, markers, lesson.outline, lesson.currentStep);
          let shown = clean;
          const parsed = lesson.outline.length === 0 ? parseOutline(clean, paper || ghRepo ? PAPER_MAX_STEPS : undefined) : null;
          if (parsed) {
            outline = newOutline(parsed.steps);
            shown = parsed.intro;
          }
          repo.addMessage(lessonId, 'teacher', shown, undefined, segments.length ? segments : null, changed);
          const idx = outline.findIndex((s) => !s.done);
          repo.updateLesson(lessonId, {
            outline,
            currentStep: idx === -1 ? outline.length : idx,
            ...(done.sessionId ? { claudeSessionId: done.sessionId } : {}),
          });
          for (const u of updates) {
            // A follow-up may have stored a newer gist while this turn ran: that one is still undelivered.
            const stale = u.delivery === 'gist' && repo.updateSideQuestion(u.id, {})?.gist !== u.gist;
            repo.updateSideQuestion(u.id, { delivery: stale ? 'question_only' : u.delivery });
          }
          // markReported only clears a run whose ran_at is unchanged, so a run that finished during the turn stays unreported.
          for (const r of runs.reported) repo.markReported(r.messageId, r.index, r.ranAt);
          try { onTurnDone?.(lessonId); } catch (err) { console.error('[lesson] onTurnDone failed', err); }
          return { ...done, text: shown, denied: offerablePaths(denied, (d) => !alreadyAllowed(d.path, repo.listLessonFiles(lessonId), setup.dirs.readDirs ?? []) && canOffer(d)) };
        }, release);
      } catch (err) {
        release();
        throw err;
      }
    },

    /** Steps keep the ids given (notes are keyed on them); steps without one get a new id. */
    setOutline(lessonId: string, input: OutlineInput, currentStep: number): Lesson {
      // A running turn applies its step-done markers to the plan it was sent with; editing now could mark the wrong step.
      if (running.has(lessonId)) throw new BusyError();
      if (!Number.isInteger(currentStep) || currentStep < 0 || currentStep > input.length)
        throw new RangeError('currentStep out of range');
      const ids = input.flatMap((s) => (s.id ? [s.id] : []));
      if (new Set(ids).size !== ids.length) throw new RangeError('duplicate step id');
      const outline: OutlineStep[] = input.map((s) => ({ id: s.id || newStepId(), title: s.title, done: s.done }));
      const l = repo.updateLesson(lessonId, { outline, currentStep });
      if (!l) throw new NotFoundError();
      return l;
    },
  };
}

export type LessonService = ReturnType<typeof createLessonService>;
