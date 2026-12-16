import type { Repo } from '@/lib/db/repo';
import type { ClaudeRunner } from '@/lib/claude/runner';
import { createHash } from 'node:crypto';
import type { Lesson, Message, Note, SideTurn } from '@/lib/types';
import { buildStepMaterial, materialHash, sideMaterial, type StepMaterial } from './material';
import {
  assignPrompt, ensureSides, extrasPrompt, parseAssign, parseExtras, parseStepNotes, stepNotesPrompt,
} from './prompts';

const DAY_MS = 86_400_000;

type Job =
  | { kind: 'assign'; lessonId: string }
  | { kind: 'step'; lessonId: string; stepId: string }
  | { kind: 'extras'; lessonId: string };
const keyOf = (j: Job) => (j.kind === 'step' ? `step\0${j.lessonId}\0${j.stepId}` : `${j.kind}\0${j.lessonId}`);

/** The lesson's notes in outline order (steps without a note, and notes of deleted steps, left out). */
const orderedNotes = (lesson: Lesson, notes: Note[]): { title: string; note: Note }[] => {
  const byStep = new Map(notes.map((n) => [n.stepId, n]));
  return lesson.outline.flatMap((s) => {
    const note = byStep.get(s.id);
    return note ? [{ title: s.title, note }] : [];
  });
};

/** What chapter end matter is written from: a hash of every step note's `basedOn`, in outline order. */
const extrasHash = (ordered: { note: Note }[]) =>
  createHash('sha1').update(JSON.stringify(ordered.map((o) => [o.note.stepId, o.note.basedOn]))).digest('hex');

/** Teacher messages with no segments while the lesson has an outline: written before segments existed. */
const legacyMessages = (lesson: Lesson, messages: Message[]) =>
  lesson.outline.length === 0 ? [] : messages.filter((m) => m.role === 'teacher' && m.segments === null);

/**
 * A fresh, tool-less run; resolves to the final text, or throws on an error event, no result, or
 * `timeoutMs` passing. The abort signal reaches the runner (which kills the process), and the wait
 * itself is raced against it too, so even a runner that ignores the signal cannot hold the queue.
 */
async function runFresh(runner: ClaudeRunner, prompt: string, model: string, timeoutMs: number): Promise<string> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new Error(`notes run timed out after ${timeoutMs} ms`));
    }, timeoutMs);
  });
  timedOut.catch(() => {});
  const it = runner.run({ prompt, tools: 'none', model }, ac.signal)[Symbol.asyncIterator]();
  let text: string | null = null;
  try {
    while (true) {
      const r = await Promise.race([it.next(), timedOut]);
      if (r.done) break;
      const e = r.value;
      if (e.type === 'done') text = e.text;
      else if (e.type === 'error') throw new Error(`${e.error}: ${e.message}`);
    }
  } catch (err) {
    // Release the runner without waiting on it (a hung one may never settle).
    void it.return?.(undefined)?.catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (text === null) throw new Error(ac.signal.aborted ? 'aborted' : 'no result');
  return text;
}

/**
 * Keeps one Markdown note per outline step up to date, in the background. One job runs at a time
 * across the app (a FIFO of lesson/step keys, deduped), requests are debounced per lesson, and every
 * run is a fresh `claude -p` with no tools: the lesson's session, lock and prompts are never touched.
 */
export function createNotesService(deps: {
  repo: Repo;
  runner: ClaudeRunner;
  debounceMs?: number;
  /** A notes run still going after this long is aborted and counts as a failure. */
  runTimeoutMs?: number;
  /** After end matter fails for some notes, asking again for the same notes waits this long. */
  extrasRetryMs?: number;
}) {
  const { repo, runner, debounceMs = 3000, runTimeoutMs = 180_000, extrasRetryMs = 60_000 } = deps;
  /** Lesson → the notes hash whose end matter last failed, and when. */
  const extrasFailed = new Map<string, { hash: string; at: number }>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const queue: Job[] = [];
  const queued = new Set<string>();
  let inFlight: Job | null = null;
  let pumping = false;
  let waiters: (() => void)[] = [];

  const idle = () => timers.size === 0 && !pumping && queue.length === 0;
  const checkIdle = () => {
    if (!idle()) return;
    const w = waiters;
    waiters = [];
    for (const r of w) r();
  };

  function read(lessonId: string) {
    const lesson = repo.getLesson(lessonId);
    if (!lesson) return null;
    const messages = repo.listMessages(lessonId);
    const sides = repo.listSideQuestions(lessonId);
    const turns: Record<string, SideTurn[]> = {};
    for (const sq of sides) if (sq.status === 'done' && sq.gist) turns[sq.id] = repo.listSideTurns(sq.id);
    return { lesson, messages, sides, turns };
  }

  const hasMaterial = (m: StepMaterial) => m.teacher.length > 0 || m.sides.length > 0;

  function staleSteps(lessonId: string): string[] {
    const r = read(lessonId);
    if (!r) return [];
    const notes = new Map(repo.getNotes(lessonId).map((n) => [n.stepId, n]));
    return r.lesson.outline
      .filter((step) => {
        const m = buildStepMaterial(r.lesson, r.messages, r.sides, r.turns, step.id);
        return hasMaterial(m) && notes.get(step.id)?.basedOn !== materialHash(m);
      })
      .map((s) => s.id);
  }

  function enqueue(job: Job) {
    const k = keyOf(job);
    if (queued.has(k)) return;
    queued.add(k);
    queue.push(job);
  }

  function enqueueStale(lessonId: string) {
    for (const stepId of staleSteps(lessonId)) enqueue({ kind: 'step', lessonId, stepId });
  }

  /** Null when the lesson is unknown; `hasNotes` false when there is nothing to write end matter from. */
  function extrasState(lessonId: string) {
    const lesson = repo.getLesson(lessonId);
    if (!lesson) return null;
    const ordered = orderedNotes(lesson, repo.getNotes(lessonId));
    const hash = extrasHash(ordered);
    return { lesson, ordered, hash, hasNotes: ordered.length > 0, stale: ordered.length > 0 && repo.getExtras(lessonId)?.basedOn !== hash };
  }

  /** Queues the end matter if stale, unless it just failed for these same notes. */
  function enqueueExtras(lessonId: string) {
    const st = extrasState(lessonId);
    if (!st?.stale) return;
    const f = extrasFailed.get(lessonId);
    if (f && f.hash === st.hash && Date.now() - f.at < extrasRetryMs) return;
    enqueue({ kind: 'extras', lessonId });
  }

  /** Ruling R1: a finished lesson (every step's note final, none stale) gets its end matter. */
  function autoExtras(lessonId: string) {
    const lesson = repo.getLesson(lessonId);
    if (!lesson || lesson.outline.length === 0) return;
    const notes = new Map(repo.getNotes(lessonId).map((n) => [n.stepId, n]));
    if (!lesson.outline.every((s) => notes.get(s.id)?.status === 'final')) return;
    if (staleSteps(lessonId).length > 0) return;
    enqueueExtras(lessonId);
  }

  /** Legacy messages go through a model assignment first; a lone legacy message (a new lesson's intro) goes to step 1. */
  function schedule(lessonId: string) {
    const r = read(lessonId);
    if (!r) return;
    const legacy = legacyMessages(r.lesson, r.messages);
    if (legacy.length === 1) {
      repo.setSegments(legacy[0].id, [{ stepId: r.lesson.outline[0].id, start: 0, end: legacy[0].content.length }]);
    }
    if (legacy.length > 1) enqueue({ kind: 'assign', lessonId });
    else {
      enqueueStale(lessonId);
      autoExtras(lessonId);
    }
  }

  async function runAssign(lessonId: string) {
    try {
      const r = read(lessonId);
      if (!r) return;
      const { outline } = r.lesson;
      const legacy = legacyMessages(r.lesson, r.messages);
      if (legacy.length === 0) return;
      const out = await runFresh(runner, assignPrompt(outline, legacy), 'sonnet', runTimeoutMs);
      const map = parseAssign(out, outline, legacy);
      // An answer with no usable line is a failed call: stay legacy and retry on the next request.
      if (Object.keys(map).length === 0) throw new Error('no valid <assign> lines in answer');
      // Unassigned messages follow the nearest earlier assigned one (else step 1), so the lesson is
      // never sent for assignment again.
      let prev = outline[0].id;
      for (const m of legacy) {
        const stepId = map[m.id] ?? prev;
        prev = stepId;
        repo.setSegments(m.id, [{ stepId, start: 0, end: m.content.length }]);
      }
    } catch (err) {
      console.error('[notes] assignment failed', lessonId, err);
    } finally {
      // Steps with segmented material can still be written, whether or not the assignment worked.
      enqueueStale(lessonId);
    }
  }

  async function runStep(lessonId: string, stepId: string) {
    // Fresh material at start, not at queue time.
    const r = read(lessonId);
    if (!r || !r.lesson.outline.some((s) => s.id === stepId)) return;
    const m = buildStepMaterial(r.lesson, r.messages, r.sides, r.turns, stepId);
    if (!hasMaterial(m)) return;
    const hash = materialHash(m);
    const note = repo.getNotes(lessonId).find((n) => n.stepId === stepId);
    if (note?.basedOn === hash) return;
    const generation = note?.generation ?? 0;
    const final = m.done;
    const out = await runFresh(runner, stepNotesPrompt(m, note?.body ?? null, { paper: !!repo.lessonPaper(lessonId), repo: !!repo.lessonRepo(lessonId) }), final ? 'sonnet' : 'haiku', runTimeoutMs);
    const parsed = parseStepNotes(out);
    if (!parsed) throw new Error('empty notes output');
    const { body, margins } = ensureSides(parsed.body, parsed.margins, m.sides);
    // A newer write got there first: putNote refuses and this run is dropped.
    const wrote = repo.putNote(
      { lessonId, stepId, body, margins, status: final ? 'final' : 'draft', basedOn: hash, generation: generation + 1 },
      generation,
    );
    if (wrote && final) autoExtras(lessonId);
  }

  async function runExtras(lessonId: string) {
    // Fresh notes at start, not at queue time.
    const st = extrasState(lessonId);
    if (!st?.stale) return;
    const current = repo.getExtras(lessonId);
    const r = read(lessonId)!;
    const sides = r.sides.filter((sq) => sq.status === 'done' && !!sq.gist).map((sq) => sideMaterial(sq, r.turns[sq.id] ?? []));
    const notes = st.ordered.map(({ title, note }) => ({ title, body: note.body, margins: note.margins }));
    const paper = !!repo.lessonPaper(lessonId);
    const codebase = !!repo.lessonRepo(lessonId);
    try {
      const out = await runFresh(runner, extrasPrompt(st.lesson.title, notes, sides, { paper, repo: codebase }), 'sonnet', runTimeoutMs);
      const parsed = parseExtras(out, { glance: paper || codebase });
      if (!parsed) throw new Error(`no <key_ideas>/<review>${paper || codebase ? '/<glance>' : ''} in end matter output`);
      // A newer write got there first: putExtras refuses and this run is dropped.
      repo.putExtras({ lessonId, ...parsed, basedOn: st.hash }, current?.generation ?? 0);
      extrasFailed.delete(lessonId);
    } catch (err) {
      extrasFailed.set(lessonId, { hash: st.hash, at: Date.now() });
      throw err;
    }
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const job = queue.shift()!;
        queued.delete(keyOf(job));
        inFlight = job;
        try {
          if (job.kind === 'assign') await runAssign(job.lessonId);
          else if (job.kind === 'extras') await runExtras(job.lessonId);
          else await runStep(job.lessonId, job.stepId);
        } catch (err) {
          console.error('[notes] update failed', job.lessonId, job.kind === 'step' ? job.stepId : '', err);
        } finally {
          inFlight = null;
        }
      }
    } finally {
      pumping = false;
      checkIdle();
    }
  }

  function request(lessonId: string, delay = debounceMs): void {
    try {
      const t = timers.get(lessonId);
      if (t) clearTimeout(t);
      timers.set(lessonId, setTimeout(() => {
        timers.delete(lessonId);
        try {
          schedule(lessonId);
        } catch (err) {
          console.error('[notes] request failed', lessonId, err);
        }
        void pump();
        checkIdle();
      }, delay));
    } catch (err) {
      console.error('[notes] request failed', lessonId, err);
    }
  }

  return {
    /** Debounced: after the quiet period, queues every stale step of the lesson. Never throws. */
    request: (lessonId: string) => request(lessonId),

    /** Steps with material whose note is missing or was written from different material. */
    staleSteps(lessonId: string): string[] {
      try { return staleSteps(lessonId); } catch (err) { console.error('[notes] staleSteps failed', lessonId, err); return []; }
    },

    /** Step ids of this lesson that are queued or being written now. */
    updating(lessonId: string): string[] {
      const ids = new Set<string>();
      // While a legacy lesson's messages are being assigned, any of its steps may change.
      if (inFlight?.kind === 'assign' && inFlight.lessonId === lessonId) {
        for (const st of repo.getLesson(lessonId)?.outline ?? []) ids.add(st.id);
      }
      for (const j of inFlight ? [inFlight, ...queue] : queue) if (j.kind === 'step' && j.lessonId === lessonId) ids.add(j.stepId);
      return [...ids];
    },

    /**
     * Queues the chapter's key ideas and review questions (sonnet, same queue as notes) when they are
     * stale and the lesson has notes. Never throws.
     */
    requestExtras(lessonId: string): void {
      try {
        enqueueExtras(lessonId);
        void pump();
      } catch (err) {
        console.error('[notes] requestExtras failed', lessonId, err);
      }
    },

    /** The lesson has notes and its end matter is missing or was written from different notes. */
    extrasStale(lessonId: string): boolean {
      try { return !!extrasState(lessonId)?.stale; } catch (err) { console.error('[notes] extrasStale failed', lessonId, err); return false; }
    },

    /** The lesson's end matter is queued or being written now. */
    extrasUpdating(lessonId: string): boolean {
      return (inFlight ? [inFlight, ...queue] : queue).some((j) => j.kind === 'extras' && j.lessonId === lessonId);
    },

    /** On startup: queue the stale steps of lessons updated in the last `days` days. */
    resumeRecent(days = 7): void {
      try {
        const since = Date.now() - days * DAY_MS;
        for (const l of repo.listLessons()) if (l.updatedAt >= since) request(l.id);
      } catch (err) {
        console.error('[notes] resumeRecent failed', err);
      }
    },

    /** Resolves when no request is pending and nothing is queued or running (for tests). */
    settled(): Promise<void> {
      if (idle()) return Promise.resolve();
      return new Promise((r) => { waiters.push(r); });
    },
  };
}

export type NotesService = ReturnType<typeof createNotesService>;
