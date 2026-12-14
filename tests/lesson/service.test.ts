import { describe, it, expect } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { createFakeRunner, type ClaudeRunner } from '@/lib/claude/runner';
import type { RunOpts } from '@/lib/claude/args';
import type { ClaudeEvent } from '@/lib/claude/stream';
import { BusyError, NotFoundError, NothingToRetryError, createLessonService, renderTranscript } from '@/lib/lesson/service';
import { TEACHER_SYSTEM, outlinePrompt } from '@/lib/teacher/prompts';
import { segmentReply } from '@/lib/notes/segments';
import { extractStepDone } from '@/lib/teacher/outline';

const plain = (o: { title: string; done: boolean }[]) => o.map(({ title, done }) => ({ title, done }));

const OUTLINE = 'Welcome!\n```outline\n["One","Two","Three"]\n```';
const done = (text: string, sessionId = 's1'): ClaudeEvent[] => [
  { type: 'session', sessionId }, { type: 'text', delta: text }, { type: 'done', sessionId, text },
];
const collect = async (it: AsyncIterable<ClaudeEvent>) => { const r: ClaudeEvent[] = []; for await (const e of it) r.push(e); return r; };

function setup(script: (o: RunOpts, n: number) => ClaudeEvent[]) {
  const repo = createRepo(openDb(':memory:'));
  const calls: RunOpts[] = [];
  const runner = createFakeRunner((o) => { calls.push(o); return script(o, calls.length); });
  return { repo, calls, svc: createLessonService({ repo, runner }) };
}
const started = async (s: ReturnType<typeof setup>) => {
  const { lesson, events } = s.svc.startLesson('  Rust  ');
  await collect(events);
  return lesson.id;
};

describe('lesson service', () => {
  it('startLesson stores outline and intro', async () => {
    const s = setup(() => done(OUTLINE));
    const { lesson, events } = s.svc.startLesson('  Rust  ');
    expect(lesson.title).toBe('Rust');
    await collect(events);
    const l = s.repo.getLesson(lesson.id)!;
    expect(plain(l.outline)).toEqual([{ title: 'One', done: false }, { title: 'Two', done: false }, { title: 'Three', done: false }]);
    expect(l.outline.every((x) => typeof x.id === 'string' && x.id.length > 0)).toBe(true);
    expect(new Set(l.outline.map((x) => x.id)).size).toBe(3);
    expect(l.currentStep).toBe(0);
    expect(l.claudeSessionId).toBe('s1');
    const msgs = s.repo.listMessages(lesson.id);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'teacher']);
    expect(msgs[0].content).toBe('Rust');
    expect(msgs[0].sentContent).toContain('Rust');
    expect(msgs[1].content).toBe('Welcome!');
    expect(s.calls[0].appendSystemPrompt).toBe(TEACHER_SYSTEM);
    expect(s.calls[0].tools).toBe('web');
  });

  it('startLesson without a parsable outline keeps the full text', async () => {
    const s = setup(() => done('just prose'));
    const id = await started(s);
    expect(s.repo.getLesson(id)!.outline).toEqual([]);
    expect(s.repo.getLesson(id)!.claudeSessionId).toBe('s1');
    expect(s.repo.listMessages(id)[1].content).toBe('just prose');
  });

  it('sendTurn sends lessonContext + side block + text and shows only text', async () => {
    const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : done('answer', 's2')));
    const id = await started(s);
    const sq = s.repo.createSideQuestion(id, { messageId: 'm', exact: 'ownership', prefix: '', suffix: '' }, 'why?');
    await collect(s.svc.sendTurn(id, 'next please'));
    const sent = s.calls[1].prompt;
    expect(sent).toContain('<outline>');
    expect(sent).toContain('ownership');
    expect(sent.endsWith('next please')).toBe(true);
    expect(sent.indexOf('<outline>')).toBeLessThan(sent.indexOf('<side_questions>'));
    expect(s.calls[1].resume).toBe('s1');
    const msgs = s.repo.listMessages(id);
    expect(msgs[2].content).toBe('next please');
    expect(msgs[2].sentContent).toBe(sent);
    expect(msgs[3].content).toBe('answer');
    expect(s.repo.getLesson(id)!.claudeSessionId).toBe('s2');
    expect(s.repo.listSideQuestions(id).find((q) => q.id === sq.id)!.delivery).toBe('question_only');
  });

  it('step-done marker advances currentStep and is stripped', async () => {
    const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : done('Good.<step-done n="1"/>')));
    const id = await started(s);
    await collect(s.svc.sendTurn(id, 'ok'));
    const l = s.repo.getLesson(id)!;
    expect(l.outline.map((x) => x.done)).toEqual([true, false, false]);
    expect(l.currentStep).toBe(1);
    expect(s.repo.listMessages(id)[3].content).toBe('Good.');
  });

  it('step-done ignores out-of-range and all done sets currentStep to length', async () => {
    const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : done('x<step-done n="9"/><step-done n="1"/><step-done n="2"/><step-done n="3"/>')));
    const id = await started(s);
    await collect(s.svc.sendTurn(id, 'ok'));
    const l = s.repo.getLesson(id)!;
    expect(l.outline.every((x) => x.done)).toBe(true);
    expect(l.currentStep).toBe(3);
  });

  it('side questions never change outline or currentStep', async () => {
    const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : done('plain reply')));
    const id = await started(s);
    s.repo.createSideQuestion(id, { messageId: 'm', exact: 'x', prefix: '', suffix: '' }, 'q');
    const before = s.repo.getLesson(id)!;
    await collect(s.svc.sendTurn(id, 'hi'));
    const after = s.repo.getLesson(id)!;
    expect(after.outline).toEqual(before.outline);
    expect(after.currentStep).toBe(before.currentStep);
  });

  it('delivery updates only applied on done', async () => {
    const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : n === 2 ? [{ type: 'error', error: 'failed', message: 'boom' }] : done('ok')));
    const id = await started(s);
    const sq = s.repo.createSideQuestion(id, { messageId: 'm', exact: 'x', prefix: '', suffix: '' }, 'q');
    const ev = await collect(s.svc.sendTurn(id, 'hi'));
    expect(ev.at(-1)!.type).toBe('error');
    expect(s.repo.listSideQuestions(id)[0].delivery).toBe('none');
    expect(s.repo.listMessages(id).map((m) => m.role)).toEqual(['user', 'teacher', 'user']);
    expect(s.repo.getLesson(id)!.claudeSessionId).toBe('s1');
    await collect(s.svc.sendTurn(id, 'again'));
    expect(s.calls[2].prompt).toContain('<side_questions>');
    expect(s.repo.listSideQuestions(id).find((q) => q.id === sq.id)!.delivery).toBe('question_only');
  });

  it('rejects a turn while one is in flight, then frees the lock', async () => {
    const repo = createRepo(openDb(':memory:'));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let n = 0;
    const runner: ClaudeRunner = {
      async *run() {
        n++;
        if (n > 1) await gate;
        yield* done(n === 1 ? OUTLINE : 'late');
      },
    };
    const svc = createLessonService({ repo, runner });
    const { lesson, events } = svc.startLesson('T');
    await collect(events);
    const first = svc.sendTurn(lesson.id, 'a');
    expect(() => svc.sendTurn(lesson.id, 'b')).toThrow(BusyError);
    release();
    await collect(first);
    expect(() => svc.sendTurn(lesson.id, 'c')).not.toThrow();
  });

  it('isBusy is true only while a run is in flight', async () => {
    const repo = createRepo(openDb(':memory:'));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let n = 0;
    const runner: ClaudeRunner = {
      async *run() {
        n++;
        if (n === 2) await gate;
        yield* done(n === 1 ? OUTLINE : 'reply');
      },
    };
    const svc = createLessonService({ repo, runner });
    const { lesson, events } = svc.startLesson('T');
    expect(svc.isBusy(lesson.id)).toBe(true);
    await collect(events);
    expect(svc.isBusy(lesson.id)).toBe(false);
    const turn = svc.sendTurn(lesson.id, 'go');
    expect(svc.isBusy(lesson.id)).toBe(true);
    release();
    await collect(turn);
    expect(svc.isBusy(lesson.id)).toBe(false);
    expect(svc.isBusy('unknown')).toBe(false);
  });

  it('throws NotFoundError for unknown lesson', () => {
    const s = setup(() => done('x'));
    expect(() => s.svc.sendTurn('nope', 'hi')).toThrow(NotFoundError);
  });

  it('persists the turn even if the consumer stops reading', async () => {
    const repo = createRepo(openDb(':memory:'));
    let n = 0;
    const runner: ClaudeRunner = {
      async *run() {
        n++;
        const evs = n === 1 ? done(OUTLINE) : done('persisted');
        for (const e of evs) { await new Promise((r) => setTimeout(r, 5)); yield e; }
      },
    };
    const svc = createLessonService({ repo, runner });
    const { lesson, events } = svc.startLesson('T');
    await collect(events);
    const it = svc.sendTurn(lesson.id, 'hi')[Symbol.asyncIterator]();
    await it.next();
    await it.return?.();
    await new Promise((r) => setTimeout(r, 100));
    expect(repo.listMessages(lesson.id).at(-1)!.content).toBe('persisted');
    expect(() => svc.sendTurn(lesson.id, 'next')).not.toThrow();
  });

  it('late consumer replays buffered events', async () => {
    const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : done('hello')));
    const id = await started(s);
    const it = s.svc.sendTurn(id, 'hi');
    await new Promise((r) => setTimeout(r, 20));
    expect((await collect(it)).map((e) => e.type)).toEqual(['session', 'text', 'done']);
  });

  it('rebuild prompt uses sentContent', async () => {
    const s = setup((o, n) => {
      if (n === 1) return done(OUTLINE);
      if (n === 2) return o.resume ? [{ type: 'error', error: 'session_missing', message: 'gone' }] : done('ok');
      return done('ok');
    });
    const id = await started(s);
    await collect(s.svc.sendTurn(id, 'second'));
    const rebuilt = s.calls[2];
    expect(rebuilt.resume).toBeUndefined();
    expect(rebuilt.prompt).toContain('<prior_lesson>');
    expect(rebuilt.prompt).toContain('Rust'); // topic turn
    expect(rebuilt.prompt).toContain('outline'); // outlinePrompt text (sentContent) not bare topic
    expect(rebuilt.prompt).toContain('Welcome!');
    expect(rebuilt.prompt.endsWith(s.calls[1].prompt)).toBe(true);
    expect(rebuilt.prompt.match(/second/g)!.length).toBe(1);
  });

  it('renderTranscript labels roles and prefers sentContent', () => {
    const t = renderTranscript([
      { id: '1', lessonId: 'l', seq: 1, role: 'user', content: 'shown', sentContent: 'sent', segments: null, changedFiles: null, createdAt: 0 },
      { id: '2', lessonId: 'l', seq: 2, role: 'teacher', content: 'reply', sentContent: null, segments: null, changedFiles: null, createdAt: 0 },
    ]);
    expect(t.startsWith('<prior_lesson>')).toBe(true);
    expect(t.endsWith('</prior_lesson>\n\n')).toBe(true);
    expect(t).toContain('sent');
    expect(t).not.toContain('shown');
    expect(t).toContain('reply');
  });

  it('stores reply segments computed from the send-time outline', async () => {
    const reply = 'Good.<step-done n="1"/> Now two.';
    const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : done(reply)));
    const id = await started(s);
    const before = s.repo.getLesson(id)!;
    await collect(s.svc.sendTurn(id, 'ok'));
    const { clean, markers } = extractStepDone(reply);
    const expected = segmentReply(clean, markers, before.outline, before.currentStep);
    const msgs = s.repo.listMessages(id);
    expect(msgs.at(-1)!.content).toBe(clean);
    expect(msgs.at(-1)!.segments).toEqual(expected.segments);
    expect(msgs.at(-1)!.segments).toEqual([
      { stepId: before.outline[0].id, start: 0, end: 5 }, { stepId: before.outline[1].id, start: 5, end: clean.length },
    ]);
    expect(s.repo.getLesson(id)!.outline).toEqual(expected.outline);
    expect(msgs.at(-2)!.segments).toBeNull();
  });

  it('setOutline keeps given ids, assigns missing ones, rejects duplicates', async () => {
    const s = setup(() => done(OUTLINE));
    const id = await started(s);
    const [a, b] = s.repo.getLesson(id)!.outline;
    const l = s.svc.setOutline(id, [{ id: b.id, title: 'B2', done: false }, { title: 'New', done: false }, { id: a.id, title: 'A', done: false }], 0);
    expect(l.outline[0].id).toBe(b.id);
    expect(l.outline[2].id).toBe(a.id);
    expect(l.outline[1].id).toBeTruthy();
    expect([a.id, b.id]).not.toContain(l.outline[1].id);
    expect(() => s.svc.setOutline(id, [{ id: a.id, title: 'X', done: false }, { id: a.id, title: 'Y', done: false }], 0)).toThrow(RangeError);
    expect(s.repo.getLesson(id)!.outline[0].title).toBe('B2');
  });

  it('setOutline validates and updates', async () => {
    const s = setup(() => done(OUTLINE));
    const id = await started(s);
    const l = s.svc.setOutline(id, [{ title: 'A', done: true }], 1);
    expect(plain(l.outline)).toEqual([{ title: 'A', done: true }]);
    expect(l.currentStep).toBe(1);
    expect(() => s.svc.setOutline(id, [{ title: 'A', done: true }], 2)).toThrow();
    expect(() => s.svc.setOutline('nope', [], 0)).toThrow(NotFoundError);
  });

  it('a follow-up gist stored mid-turn is not marked delivered; the next turn re-delivers it', async () => {
    const repo = createRepo(openDb(':memory:'));
    const calls: RunOpts[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const runner: ClaudeRunner = {
      async *run(o) {
        const n = calls.push(o);
        if (n === 2) await gate;
        yield* done(n === 1 ? OUTLINE : `reply ${n}`);
      },
    };
    const svc = createLessonService({ repo, runner });
    const { lesson, events } = svc.startLesson('T');
    await collect(events);
    const sq = repo.createSideQuestion(lesson.id, { messageId: 'm', exact: 'x', prefix: '', suffix: '' }, 'q');
    repo.updateSideQuestion(sq.id, { status: 'done', gist: 'G1' });
    const turn = collect(svc.sendTurn(lesson.id, 'a'));
    await new Promise((r) => setTimeout(r, 10));
    // A follow-up finishes while the turn runs: its new gist replaces G1 (delivery is not 'gist' yet, so no reset).
    repo.updateSideQuestion(sq.id, { gist: 'G2' });
    release();
    await turn;
    expect(calls[1].prompt).toContain('G1');
    expect(repo.listSideQuestions(lesson.id)[0].delivery).toBe('question_only');
    await collect(svc.sendTurn(lesson.id, 'b'));
    expect(calls[2].prompt).toContain('→ G2');
    expect(repo.listSideQuestions(lesson.id)[0].delivery).toBe('gist');
    await collect(svc.sendTurn(lesson.id, 'c'));
    expect(calls[3].prompt).not.toContain('<side_questions>');
  });

  it('after a failed start, the next turn seeds the transcript and asks for the outline again', async () => {
    const s = setup((_o, n) => (n === 1
      ? [{ type: 'error', error: 'failed', message: 'boom' }]
      : done('Let us begin.\n```outline\n["A","B"]\n```\nHere is a first taste.', 's9')));
    const id = await started(s);
    expect(s.repo.getLesson(id)!.claudeSessionId).toBeNull();
    expect(s.repo.getLesson(id)!.outline).toEqual([]);
    await collect(s.svc.sendTurn(id, 'hello?'));
    const p = s.calls[1].prompt;
    expect(s.calls[1].resume).toBeUndefined();
    expect(p.startsWith('<prior_lesson>')).toBe(true);
    expect(p).toContain('The student wants to learn: Rust'); // the start turn, as sent, is in the seed
    expect(p).toContain('<no_outline>');
    expect(p).toContain('```outline');
    expect(p.endsWith('hello?')).toBe(true);
    const msgs = s.repo.listMessages(id);
    expect(msgs.at(-2)!.sentContent).not.toContain('<prior_lesson>'); // stored turn has no seed (rebuilds add it)
    expect(msgs.at(-1)!.content).toBe('Let us begin.\n\nHere is a first taste.');
    const l = s.repo.getLesson(id)!;
    expect(plain(l.outline)).toEqual([{ title: 'A', done: false }, { title: 'B', done: false }]);
    expect(l.outline.every((x) => x.id)).toBe(true);
    expect(l.currentStep).toBe(0);
    expect(l.claudeSessionId).toBe('s9');
  });

  it('a lesson whose start reply had no outline asks for it on the next turn (resumed session, no seed)', async () => {
    const s = setup((_o, n) => (n === 1 ? done('just prose') : done('Plan:\n```outline\n["X","Y","Z"]\n```', 's2')));
    const id = await started(s);
    await collect(s.svc.sendTurn(id, 'go'));
    expect(s.calls[1].resume).toBe('s1');
    expect(s.calls[1].prompt).not.toContain('<prior_lesson>');
    expect(s.calls[1].prompt).toContain('<no_outline>');
    expect(s.repo.getLesson(id)!.outline.map((x) => x.title)).toEqual(['X', 'Y', 'Z']);
    expect(s.repo.listMessages(id).at(-1)!.content).toBe('Plan:');
  });

  it('retry resends a failed start in place (no new message) and stores the outline', async () => {
    const s = setup((_o, n) => (n === 1 ? [{ type: 'error', error: 'failed', message: 'boom' }] : done(OUTLINE, 's3')));
    const id = await started(s);
    await collect(s.svc.sendTurn(id, '', { retry: true }));
    expect(s.calls[1].prompt).toBe(outlinePrompt('Rust'));
    const msgs = s.repo.listMessages(id);
    expect(msgs.map((m) => [m.role, m.content])).toEqual([['user', 'Rust'], ['teacher', 'Welcome!']]);
    expect(s.repo.getLesson(id)!.outline).toHaveLength(3);
    expect(() => s.svc.sendTurn(id, '', { retry: true })).toThrow(NothingToRetryError);
    expect(s.svc.isBusy(id)).toBe(false);
  });

  it('retry resends a failed turn in place with a fresh prompt', async () => {
    const s = setup((_o, n) => (n === 2 ? [{ type: 'error', error: 'failed', message: 'boom' }] : done(n === 1 ? OUTLINE : 'ok')));
    const id = await started(s);
    await collect(s.svc.sendTurn(id, 'explain'));
    await collect(s.svc.sendTurn(id, 'ignored', { retry: true }));
    expect(s.calls[2].prompt.endsWith('explain')).toBe(true);
    expect(s.calls[2].resume).toBe('s1');
    expect(s.repo.listMessages(id).map((m) => m.content)).toEqual(['Rust', 'Welcome!', 'explain', 'ok']);
  });

  it('calls onTurn at the start of each turn', async () => {
    const repo = createRepo(openDb(':memory:'));
    const seen: string[] = [];
    let n = 0;
    const svc = createLessonService({ repo, runner: createFakeRunner(() => done(++n === 1 ? OUTLINE : 'r')), onTurn: (id) => seen.push(id) });
    const { lesson, events } = svc.startLesson('T');
    await collect(events);
    await collect(svc.sendTurn(lesson.id, 'a'));
    expect(seen).toEqual([lesson.id]);
  });

  it('setOutline is refused while a turn is running', async () => {
    const repo = createRepo(openDb(':memory:'));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let n = 0;
    const runner: ClaudeRunner = { async *run() { if (++n === 2) await gate; yield* done(n === 1 ? OUTLINE : 'r'); } };
    const svc = createLessonService({ repo, runner });
    const { lesson, events } = svc.startLesson('T');
    await collect(events);
    const turn = collect(svc.sendTurn(lesson.id, 'a'));
    expect(() => svc.setOutline(lesson.id, [{ title: 'A', done: false }], 0)).toThrow(BusyError);
    release();
    await turn;
    expect(svc.setOutline(lesson.id, [{ title: 'A', done: false }], 0).outline).toHaveLength(1);
  });

  describe('code runs', () => {
    const seedRun = (s: ReturnType<typeof setup>, id: string) => {
      const m = s.repo.addMessage(id, 'teacher', 'Try:\n```python\nprint(1)\n```');
      s.repo.startCell(id, { kind: 'lesson', messageId: m.id, index: 0 }, 'h', 'print(2)');
      s.repo.finishCell(m.id, 0, { status: 'ok', output: [{ type: 'stdout', text: '2' }], durationMs: 1, installs: [] });
      return m;
    };

    it('sendTurn includes code_runs in sentContent and marks them reported after the turn', async () => {
      const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : done('answer', 's2')));
      const id = await started(s);
      s.repo.createSideQuestion(id, { messageId: 'm', exact: 'ownership', prefix: '', suffix: '' }, 'why?');
      const m = seedRun(s, id);
      await collect(s.svc.sendTurn(id, 'next please'));
      const sent = s.calls[1].prompt;
      expect(sent).toContain('<code_runs>\nBlock 1 (edited): ok\n  changed: print(2)\n  output: 2\n</code_runs>\n\nnext please');
      expect(sent.indexOf('<side_questions>')).toBeLessThan(sent.indexOf('<code_runs>'));
      expect(s.repo.getCell(m.id, 0)!.reported).toBe(true);
      await collect(s.svc.sendTurn(id, 'again'));
      expect(s.calls[2].prompt).not.toContain('<code_runs>');
    });

    it('a failed turn marks nothing, and retry rebuilds the block', async () => {
      const s = setup((_o, n) => (n === 1 ? done(OUTLINE) : n === 2 ? [{ type: 'error', message: 'boom' } as ClaudeEvent] : done('ok', 's2')));
      const id = await started(s);
      const m = seedRun(s, id);
      await collect(s.svc.sendTurn(id, 'go')).catch(() => {});
      expect(s.repo.getCell(m.id, 0)!.reported).toBe(false);
      await collect(s.svc.sendTurn(id, '', { retry: true }));
      expect(s.calls[2].prompt).toContain('<code_runs>');
      expect(s.repo.getCell(m.id, 0)!.reported).toBe(true);
    });

    it('a run finished during the turn stays unreported', async () => {
      let m: { id: string } | undefined;
      let repoRef: ReturnType<typeof setup>['repo'];
      const s = setup((_o, n) => {
        if (n === 2) {
          repoRef.startCell(s2.id, { kind: 'lesson', messageId: m!.id, index: 0 }, 'h', 'print(3)');
          repoRef.finishCell(m!.id, 0, { status: 'ok', output: [{ type: 'stdout', text: '3' }], durationMs: 1, installs: [] });
        }
        return n === 1 ? done(OUTLINE) : done('answer', 's2');
      });
      repoRef = s.repo;
      const s2 = { id: await started(s) };
      m = seedRun(s, s2.id);
      await new Promise((r) => setTimeout(r, 5));
      await collect(s.svc.sendTurn(s2.id, 'go'));
      const c = s.repo.getCell(m.id, 0)!;
      expect(c.lastCode).toBe('print(3)');
      expect(c.reported).toBe(false);
    });
  });
});
