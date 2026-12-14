import { describe, it, expect, vi, afterEach } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import type { ClaudeRunner } from '@/lib/claude/runner';
import type { RunOpts } from '@/lib/claude/args';
import type { ClaudeEvent } from '@/lib/claude/stream';
import { createNotesService } from '@/lib/notes/service';
import { buildStepMaterial, materialHash } from '@/lib/notes/material';
import { createLessonService } from '@/lib/lesson/service';
import { createSideService } from '@/lib/side/service';
import type { OutlineStep } from '@/lib/types';

afterEach(() => vi.restoreAllMocks());

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const doneEv = (text: string, sessionId = 'N'): ClaudeEvent[] => [{ type: 'done', sessionId, text }];
const collect = async (it: AsyncIterable<ClaudeEvent>) => { const r: ClaudeEvent[] = []; for await (const e of it) r.push(e); return r; };
const isNotes = (o: RunOpts) => o.prompt.startsWith('You write study notes');
const isAssign = (o: RunOpts) => o.prompt.includes('<assign msg=');

type Hook = (o: RunOpts, n: number) => Promise<void> | void;

/** Fake runner recording calls and the most runs ever in flight at once. */
function recordingRunner(script: (o: RunOpts, n: number) => ClaudeEvent[], before?: Hook) {
  const calls: RunOpts[] = [];
  const stats = { inFlight: 0, max: 0 };
  const runner: ClaudeRunner = {
    async *run(o) {
      const n = calls.push(o);
      stats.inFlight++;
      stats.max = Math.max(stats.max, stats.inFlight);
      try {
        await before?.(o, n);
        for (const e of script(o, n)) yield e;
      } finally {
        stats.inFlight--;
      }
    },
  };
  return { runner, calls, stats };
}

const OUTLINE: OutlineStep[] = [
  { id: 'a', title: 'Alpha', done: true },
  { id: 'b', title: 'Beta', done: false },
  { id: 'c', title: 'Gamma', done: false },
];
const TEXT = 'alpha text beta text';

function seedLesson(repo: Repo, title = 'L') {
  const l = repo.createLesson(title);
  repo.addMessage(l.id, 'user', 'topic');
  const t = repo.addMessage(l.id, 'teacher', TEXT, undefined, [{ stepId: 'a', start: 0, end: 10 }, { stepId: 'b', start: 11, end: 20 }]);
  repo.updateLesson(l.id, { outline: OUTLINE, currentStep: 1, claudeSessionId: 'LESSON-SESSION' });
  return { lessonId: l.id, teacherMsgId: t.id };
}

const material = (repo: Repo, lessonId: string, stepId: string) => {
  const sides = repo.listSideQuestions(lessonId);
  const turns = Object.fromEntries(sides.map((s) => [s.id, repo.listSideTurns(s.id)]));
  return buildStepMaterial(repo.getLesson(lessonId)!, repo.listMessages(lessonId), sides, turns, stepId);
};

function setup(script?: (o: RunOpts, n: number) => ClaudeEvent[], before?: Hook, debounceMs = 0) {
  const db = openDb(':memory:');
  const repo = createRepo(db);
  const r = recordingRunner(script ?? ((o, n) => doneEv(`Notes ${n}`)), before);
  const notes = createNotesService({ repo, runner: r.runner, debounceMs });
  return { db, repo, notes, ...r };
}

const addSide = (repo: Repo, lessonId: string, messageId: string, gist: string) => {
  const sq = repo.createSideQuestion(lessonId, { messageId, exact: 'beta text', prefix: '', suffix: '' }, 'why beta?');
  repo.addSideTurn(sq.id, 'user', 'why beta?');
  repo.addSideTurn(sq.id, 'assistant', 'because');
  repo.updateSideQuestion(sq.id, { status: 'done', gist });
  return sq.id;
};

describe('notes service: basics', () => {
  it('writes a note per step with material, based on its material hash', async () => {
    const s = setup();
    const { lessonId } = seedLesson(s.repo);
    expect(s.notes.staleSteps(lessonId)).toEqual(['a', 'b']);
    s.notes.request(lessonId);
    await s.notes.settled();
    const notes = s.repo.getNotes(lessonId);
    expect(notes.map((n) => n.stepId).sort()).toEqual(['a', 'b']);
    for (const n of notes) expect(n.basedOn).toBe(materialHash(material(s.repo, lessonId, n.stepId)));
    expect(s.notes.staleSteps(lessonId)).toEqual([]);
    expect(s.notes.updating(lessonId)).toEqual([]);
  });

  it('a new or changed gist makes its step stale; the side appears once in the note', async () => {
    const s = setup();
    const { lessonId, teacherMsgId } = seedLesson(s.repo);
    s.notes.request(lessonId);
    await s.notes.settled();
    const sqId = addSide(s.repo, lessonId, teacherMsgId, 'g1');
    expect(s.notes.staleSteps(lessonId)).toEqual(['b']);
    s.notes.request(lessonId);
    await s.notes.settled();
    const b = s.repo.getNotes(lessonId).find((n) => n.stepId === 'b')!;
    expect(b.body.split(`{{side:${sqId}}}`).length - 1).toBe(1);
    expect(b.margins[sqId]).toBe('g1');
    expect(s.notes.staleSteps(lessonId)).toEqual([]);
    s.repo.updateSideQuestion(sqId, { gist: 'g2' });
    expect(s.notes.staleSteps(lessonId)).toEqual(['b']);
  });
});

describe('notes service: model choice and isolation', () => {
  it('a done step uses sonnet and is final; a step not done uses haiku and is a draft', async () => {
    const s = setup();
    const { lessonId } = seedLesson(s.repo);
    s.notes.request(lessonId);
    await s.notes.settled();
    const callFor = (title: string) => s.calls.find((c) => c.prompt.includes(`"${title}"`))!;
    expect(callFor('Alpha').model).toBe('sonnet');
    expect(callFor('Beta').model).toBe('haiku');
    const byStep = Object.fromEntries(s.repo.getNotes(lessonId).map((n) => [n.stepId, n.status]));
    expect(byStep).toEqual({ a: 'final', b: 'draft' });
  });

  it('every call is a fresh tool-less session with no system prompt', async () => {
    const s = setup();
    const { lessonId } = seedLesson(s.repo);
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.calls.length).toBe(2);
    for (const c of s.calls) {
      expect(c.tools).toBe('none');
      expect(c.resume).toBeUndefined();
      expect(c.fork).toBeUndefined();
      expect(c.appendSystemPrompt).toBeUndefined();
    }
  });
});

describe('notes service: concurrency', () => {
  it('two lessons requested together never have two runs in flight', async () => {
    const s = setup(undefined, () => sleep(5));
    const one = seedLesson(s.repo, 'one');
    const two = seedLesson(s.repo, 'two');
    s.notes.request(one.lessonId);
    s.notes.request(two.lessonId);
    await s.notes.settled();
    expect(s.calls.length).toBe(4);
    expect(s.stats.max).toBe(1);
    expect(s.repo.getNotes(one.lessonId).length).toBe(2);
    expect(s.repo.getNotes(two.lessonId).length).toBe(2);
  });

  it('three requests within the debounce window cause one run per stale step', async () => {
    const s = setup(undefined, undefined, 20);
    const { lessonId } = seedLesson(s.repo);
    s.notes.request(lessonId);
    s.notes.request(lessonId);
    await sleep(5);
    s.notes.request(lessonId);
    expect(s.calls.length).toBe(0);
    await s.notes.settled();
    expect(s.calls.length).toBe(2);
  });

  it('updating lists the step in flight and the queued steps of that lesson', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const s = setup(undefined, (_o, n) => (n === 1 ? gate : undefined));
    const { lessonId } = seedLesson(s.repo);
    s.notes.request(lessonId);
    while (s.calls.length === 0) await sleep(1);
    expect(s.notes.updating(lessonId).sort()).toEqual(['a', 'b']);
    expect(s.notes.updating('other')).toEqual([]);
    open();
    await s.notes.settled();
    expect(s.notes.updating(lessonId)).toEqual([]);
  });
});

describe('notes service: generation and failure', () => {
  it('a run whose putNote finds a newer generation is dropped', async () => {
    let repoRef!: Repo;
    let lessonRef = '';
    const s = setup(undefined, (o) => {
      if (o.prompt.includes('"Alpha"')) {
        repoRef.putNote({ lessonId: lessonRef, stepId: 'a', body: 'newer', margins: {}, status: 'draft', basedOn: 'x', generation: 1 }, 0);
      }
    });
    repoRef = s.repo;
    const { lessonId } = seedLesson(s.repo);
    lessonRef = lessonId;
    s.notes.request(lessonId);
    await s.notes.settled();
    const a = s.repo.getNotes(lessonId).find((n) => n.stepId === 'a')!;
    expect(a.body).toBe('newer');
    expect(a.generation).toBe(1);
    expect(s.notes.staleSteps(lessonId)).toContain('a');
  });

  it('a runner error or empty output keeps the previous note and leaves the step stale', async () => {
    let mode: 'ok' | 'error' | 'empty' = 'ok';
    const s = setup((_o, n) => {
      if (mode === 'error') return [{ type: 'error', error: 'failed', message: 'boom' }];
      if (mode === 'empty') return doneEv('   ');
      return doneEv(`Notes ${n}`);
    });
    const { lessonId } = seedLesson(s.repo);
    s.notes.request(lessonId);
    await s.notes.settled();
    const before = s.repo.getNotes(lessonId).find((n) => n.stepId === 'b')!;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    s.repo.addMessage(lessonId, 'teacher', 'more beta', undefined, [{ stepId: 'b', start: 0, end: 9 }]);
    for (const m of ['error', 'empty'] as const) {
      mode = m;
      s.notes.request(lessonId);
      await s.notes.settled();
      expect(s.repo.getNotes(lessonId).find((n) => n.stepId === 'b')).toEqual(before);
      expect(s.notes.staleSteps(lessonId)).toEqual(['b']);
    }
    expect(err).toHaveBeenCalled();
    mode = 'ok';
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.notes.staleSteps(lessonId)).toEqual([]);
  });

  it('request never throws, even for an unknown lesson', async () => {
    const s = setup();
    expect(() => s.notes.request('nope')).not.toThrow();
    await s.notes.settled();
    expect(s.calls.length).toBe(0);
    expect(s.notes.staleSteps('nope')).toEqual([]);
  });
});

describe('notes service: legacy lessons', () => {
  function legacyLesson(repo: Repo) {
    const l = repo.createLesson('Old');
    repo.addMessage(l.id, 'user', 'topic');
    const m1 = repo.addMessage(l.id, 'teacher', 'intro words');
    repo.addMessage(l.id, 'user', 'go on');
    const m2 = repo.addMessage(l.id, 'teacher', 'alpha body');
    repo.addMessage(l.id, 'user', 'next');
    const m3 = repo.addMessage(l.id, 'teacher', 'beta body');
    repo.updateLesson(l.id, { outline: OUTLINE, currentStep: 1, claudeSessionId: 'S' });
    return { lessonId: l.id, m1, m2, m3 };
  }

  it('runs one sonnet assignment call first, stores whole-message segments, then the steps', async () => {
    const s = setup((o, n) => (isAssign(o) ? doneEv('<assign msg="2" step="1"/>\n<assign msg="3" step="2"/>') : doneEv(`Notes ${n}`)));
    const { lessonId, m1, m2, m3 } = legacyLesson(s.repo);
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(isAssign(s.calls[0])).toBe(true);
    expect(s.calls[0].model).toBe('sonnet');
    expect(s.calls[0].tools).toBe('none');
    expect(s.calls[0].resume).toBeUndefined();
    expect(s.calls.slice(1).every(isNotes)).toBe(true);
    expect(s.calls.length).toBe(3);
    const segs = Object.fromEntries(s.repo.listMessages(lessonId).map((m) => [m.id, m.segments]));
    // msg 1 is unassigned and has no assigned message before it: it goes to the first step.
    expect(segs[m1.id]).toEqual([{ stepId: 'a', start: 0, end: m1.content.length }]);
    expect(segs[m2.id]).toEqual([{ stepId: 'a', start: 0, end: m2.content.length }]);
    expect(segs[m3.id]).toEqual([{ stepId: 'b', start: 0, end: m3.content.length }]);
    expect(s.repo.getNotes(lessonId).map((n) => n.stepId).sort()).toEqual(['a', 'b']);

    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.calls.length).toBe(3);
  });

  it('an unassigned message follows the nearest previous assigned message', async () => {
    const s = setup((o, n) => (isAssign(o) ? doneEv('<assign msg="1" step="2"/>') : doneEv(`Notes ${n}`)));
    const { lessonId, m2, m3 } = legacyLesson(s.repo);
    s.notes.request(lessonId);
    await s.notes.settled();
    const segs = Object.fromEntries(s.repo.listMessages(lessonId).map((m) => [m.id, m.segments]));
    expect(segs[m2.id]![0].stepId).toBe('b');
    expect(segs[m3.id]![0].stepId).toBe('b');
  });

  it('a failed assignment leaves the lesson legacy and retries on the next request', async () => {
    let fail = true;
    const s = setup((o, n) => {
      if (isAssign(o)) return fail ? [{ type: 'error', error: 'failed', message: 'x' }] : doneEv('<assign msg="1" step="1"/>');
      return doneEv(`Notes ${n}`);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { lessonId } = legacyLesson(s.repo);
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.calls.length).toBe(1);
    expect(s.repo.listMessages(lessonId).filter((m) => m.role === 'teacher').every((m) => m.segments === null)).toBe(true);
    expect(s.repo.getNotes(lessonId)).toEqual([]);
    fail = false;
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(isAssign(s.calls[1])).toBe(true);
    expect(s.repo.listMessages(lessonId).filter((m) => m.role === 'teacher').every((m) => m.segments !== null)).toBe(true);
  });

  it('a lone unsegmented intro is assigned to the first step without a model call', async () => {
    const s = setup();
    const l = s.repo.createLesson('New');
    s.repo.addMessage(l.id, 'user', 'topic');
    const intro = s.repo.addMessage(l.id, 'teacher', 'Welcome!');
    s.repo.updateLesson(l.id, { outline: OUTLINE, currentStep: 0 });
    s.repo.addMessage(l.id, 'user', 'go');
    s.repo.addMessage(l.id, 'teacher', 'alpha', undefined, [{ stepId: 'a', start: 0, end: 5 }]);
    s.notes.request(l.id);
    await s.notes.settled();
    expect(s.calls.some(isAssign)).toBe(false);
    expect(s.repo.listMessages(l.id).find((m) => m.id === intro.id)!.segments).toEqual([{ stepId: 'a', start: 0, end: 8 }]);
  });

  it('a lesson without an outline is left alone', async () => {
    const s = setup();
    const l = s.repo.createLesson('No plan');
    s.repo.addMessage(l.id, 'user', 'topic');
    s.repo.addMessage(l.id, 'teacher', 'prose');
    s.notes.request(l.id);
    await s.notes.settled();
    expect(s.calls.length).toBe(0);
  });
});

describe('notes service: startup', () => {
  it('resumeRecent queues stale steps only for lessons updated in the last 7 days', async () => {
    const s = setup();
    const recent = seedLesson(s.repo, 'recent');
    const old = seedLesson(s.repo, 'old');
    s.db.prepare('UPDATE lessons SET updated_at = ? WHERE id = ?').run(Date.now() - 8 * 86_400_000, old.lessonId);
    s.notes.resumeRecent();
    await s.notes.settled();
    expect(s.repo.getNotes(recent.lessonId).length).toBe(2);
    expect(s.repo.getNotes(old.lessonId)).toEqual([]);
  });
});

describe('notes service: the lesson is unaffected', () => {
  it('a turn sent while a notes run is in flight is not blocked, and isBusy is unaffected', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const { runner, calls } = recordingRunner(
      (o, n) => (isNotes(o) ? doneEv(`Notes ${n}`) : doneEv('Teacher reply', 'LESSON-SESSION')),
      (o) => (isNotes(o) ? gate : undefined),
    );
    const repo = createRepo(openDb(':memory:'));
    const notes = createNotesService({ repo, runner, debounceMs: 0 });
    const lessons = createLessonService({ repo, runner, onTurnDone: (id) => notes.request(id) });
    const { lessonId } = seedLesson(repo);
    notes.request(lessonId);
    while (!calls.some(isNotes)) await sleep(1);
    expect(lessons.isBusy(lessonId)).toBe(false);
    const events = await collect(lessons.sendTurn(lessonId, 'next please'));
    expect(events.at(-1)!.type).toBe('done');
    expect(lessons.isBusy(lessonId)).toBe(false);
    expect(repo.listMessages(lessonId).at(-1)!.content).toBe('Teacher reply');
    expect(notes.updating(lessonId)).toContain('a');
    open();
    await notes.settled();
    expect(notes.staleSteps(lessonId)).toEqual([]);
  });
});

describe('hooks', () => {
  it('onTurnDone runs after the reply is stored, and a throwing hook does not break the turn', async () => {
    const { runner } = recordingRunner(() => doneEv('Reply', 'S'));
    const repo = createRepo(openDb(':memory:'));
    const { lessonId } = seedLesson(repo);
    const seen: string[] = [];
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const lessons = createLessonService({ repo, runner, onTurnDone: (id) => {
      seen.push(repo.listMessages(id).at(-1)!.content);
      throw new Error('hook');
    } });
    const events = await collect(lessons.sendTurn(lessonId, 'hi'));
    expect(events.at(-1)!.type).toBe('done');
    expect(seen).toEqual(['Reply']);
    expect(err).toHaveBeenCalled();
  });

  it('onGist runs after a gist is stored', async () => {
    const { runner } = recordingRunner((o) => doneEv(o.model === 'haiku' ? 'the gist' : 'side answer', 'SS'));
    const repo = createRepo(openDb(':memory:'));
    const { lessonId, teacherMsgId } = seedLesson(repo);
    const seen: (string | null)[] = [];
    const side = createSideService({ repo, runner, onGist: (id) => {
      seen.push(repo.listSideQuestions(id)[0].gist);
    } });
    const { events } = side.ask(lessonId, { messageId: teacherMsgId, exact: 'beta text', prefix: '', suffix: '' }, 'why?');
    await collect(events);
    await side.pendingGists();
    expect(seen).toEqual(['the gist']);
  });
});

describe('notes service: fix round 1', () => {
  it('a run that never finishes is aborted after runTimeoutMs; the previous note is kept and the queue moves on', async () => {
    const calls: RunOpts[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    let hang = false;
    const runner: ClaudeRunner = {
      async *run(o, signal) {
        calls.push(o);
        signals.push(signal);
        if (hang && o.prompt.includes('"Alpha"')) {
          // Never yields until aborted, then ends with nothing (like a killed process).
          await new Promise<void>((r) => signal?.addEventListener('abort', () => r(), { once: true }));
          return;
        }
        yield* doneEv(`Notes ${calls.length}`);
      },
    };
    const repo = createRepo(openDb(':memory:'));
    const notes = createNotesService({ repo, runner, debounceMs: 0, runTimeoutMs: 30 });
    const { lessonId } = seedLesson(repo);
    notes.request(lessonId);
    await notes.settled();
    const before = repo.getNotes(lessonId).find((n) => n.stepId === 'a')!;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    repo.addMessage(lessonId, 'teacher', 'more of both', undefined, [{ stepId: 'a', start: 0, end: 4 }, { stepId: 'b', start: 5, end: 12 }]);
    hang = true;
    notes.request(lessonId);
    await notes.settled();
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    expect(repo.getNotes(lessonId).find((n) => n.stepId === 'a')).toEqual(before);
    expect(notes.staleSteps(lessonId)).toEqual(['a']);
    expect(calls.length).toBe(4);
    expect(err).toHaveBeenCalled();
  });

  it('a runner that ignores the abort signal still times out', async () => {
    let n = 0;
    const runner: ClaudeRunner = {
      async *run() {
        n++;
        if (n === 1) await new Promise<void>(() => {});
        yield* doneEv(`Notes ${n}`);
      },
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const repo = createRepo(openDb(':memory:'));
    const notes = createNotesService({ repo, runner, debounceMs: 0, runTimeoutMs: 30 });
    const { lessonId } = seedLesson(repo);
    notes.request(lessonId);
    await notes.settled();
    expect(n).toBe(2);
    expect(notes.staleSteps(lessonId)).toEqual(['a']);
  });

  it('an assignment answer with no valid lines is a failure: the lesson stays legacy and is retried', async () => {
    let answer = 'I am not sure.';
    const s = setup((o, n) => (isAssign(o) ? doneEv(answer) : doneEv(`Notes ${n}`)));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const l = s.repo.createLesson('Old');
    s.repo.addMessage(l.id, 'teacher', 'one');
    s.repo.addMessage(l.id, 'teacher', 'two');
    s.repo.updateLesson(l.id, { outline: OUTLINE, currentStep: 0 });
    s.notes.request(l.id);
    await s.notes.settled();
    expect(s.repo.listMessages(l.id).every((m) => m.segments === null)).toBe(true);
    expect(err).toHaveBeenCalled();
    answer = '<assign msg="2" step="2"/>';
    s.notes.request(l.id);
    await s.notes.settled();
    expect(s.calls.filter(isAssign).length).toBe(2);
    expect(s.repo.listMessages(l.id).map((m) => m.segments![0].stepId)).toEqual(['a', 'b']);
  });

  it('updating reports the outline steps while an assignment for the lesson is in flight', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const s = setup((o, n) => (isAssign(o) ? doneEv('<assign msg="1" step="1"/>') : doneEv(`Notes ${n}`)), (o) => (isAssign(o) ? gate : undefined));
    const l = s.repo.createLesson('Old');
    s.repo.addMessage(l.id, 'teacher', 'one');
    s.repo.addMessage(l.id, 'teacher', 'two');
    s.repo.updateLesson(l.id, { outline: OUTLINE, currentStep: 0 });
    s.notes.request(l.id);
    while (s.calls.length === 0) await sleep(1);
    expect(s.notes.updating(l.id).sort()).toEqual(['a', 'b', 'c']);
    expect(s.notes.updating('other')).toEqual([]);
    open();
    await s.notes.settled();
    expect(s.notes.updating(l.id)).toEqual([]);
  });
});
