import { describe, it, expect } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import type { ClaudeRunner } from '@/lib/claude/runner';
import type { RunOpts } from '@/lib/claude/args';
import type { ClaudeEvent } from '@/lib/claude/stream';
import { BusyError, NotFoundError, createLessonService } from '@/lib/lesson/service';
import { createSideService } from '@/lib/side/service';
import { REPO_SYSTEM, PAPER_SYSTEM, SIDE_FOLLOWUP_FRAMING, TEACHER_SYSTEM, sideQuestionPrompt } from '@/lib/teacher/prompts';

const doneEv = (text: string, sessionId: string): ClaudeEvent[] => [
  { type: 'session', sessionId }, { type: 'text', delta: text }, { type: 'done', sessionId, text },
];
const collect = async (it: AsyncIterable<ClaudeEvent>) => { const r: ClaudeEvent[] = []; for await (const e of it) r.push(e); return r; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const anchor = { messageId: 'm1', exact: 'borrow checker', prefix: 'the ', suffix: ' rules' };

/** Fake runner: script returns events; optional per-call delay (ms). */
function delayingRunner(script: (o: RunOpts, n: number) => ClaudeEvent[], delay: (o: RunOpts, n: number) => number = () => 0) {
  const calls: RunOpts[] = [];
  const runner: ClaudeRunner = {
    async *run(o) {
      const n = calls.push(o);
      const d = delay(o, n);
      if (d) await sleep(d);
      for (const e of script(o, n)) yield e;
    },
  };
  return { runner, calls };
}

function setup(script: (o: RunOpts, n: number) => ClaudeEvent[], delay?: (o: RunOpts, n: number) => number, lessonSession: string | null = 'LS') {
  const repo = createRepo(openDb(':memory:'));
  const { runner, calls } = delayingRunner(script, delay);
  const lesson = repo.createLesson('Rust');
  repo.addMessage(lesson.id, 'user', 'Rust', 'start Rust');
  repo.addMessage(lesson.id, 'teacher', 'the borrow checker rules');
  repo.updateLesson(lesson.id, { outline: [{ id: 'a', title: 'A', done: true }, { id: 'b', title: 'B', done: false }], currentStep: 1, claudeSessionId: lessonSession });
  const svc = createSideService({ repo, runner });
  return { repo, calls, svc, lessonId: lesson.id, runner };
}
const isGist = (o: RunOpts) => o.model === 'haiku';
const std = (o: RunOpts, n: number) => (isGist(o) ? doneEv('  the gist  ', 'g') : doneEv(`answer ${n}`, `fork${n}`));

describe('side service', () => {
  it('ask forks the lesson session and stores the fork id', async () => {
    const s = setup(std);
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    expect(s.calls[0]).toMatchObject({ resume: 'LS', fork: true, appendSystemPrompt: TEACHER_SYSTEM, tools: 'web' });
    expect(s.calls[0].prompt).toContain('borrow checker');
    expect(s.calls[0].prompt).toContain('why?');
    const sq = s.repo.listSideQuestions(s.lessonId).find((q) => q.id === sideQuestion.id)!;
    expect(sq.claudeSessionId).toBe('fork1');
    expect(sq.status).toBe('done');
    expect(s.repo.listSideTurns(sq.id).map((t) => [t.role, t.content])).toEqual([['user', 'why?'], ['assistant', 'answer 1']]);
    await s.svc.pendingGists();
  });

  it('ask never modifies lesson session, outline or currentStep', async () => {
    const s = setup(std);
    const before = s.repo.getLesson(s.lessonId)!;
    await collect(s.svc.ask(s.lessonId, anchor, 'why?').events);
    await s.svc.pendingGists();
    const after = s.repo.getLesson(s.lessonId)!;
    expect(after.claudeSessionId).toBe(before.claudeSessionId);
    expect(after.outline).toEqual(before.outline);
    expect(after.currentStep).toBe(before.currentStep);
  });

  it('gist stored after answer', async () => {
    const s = setup(std);
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    await s.svc.pendingGists();
    const g = s.calls.find(isGist)!;
    expect(g).toMatchObject({ model: 'haiku', tools: 'none' });
    expect(g.appendSystemPrompt).toBeUndefined();
    expect(s.repo.listSideQuestions(s.lessonId).find((q) => q.id === sideQuestion.id)!.gist).toBe('the gist');
  });

  it('gist does not delay the done event', async () => {
    const s = setup(std, (o) => (isGist(o) ? 80 : 0));
    const t0 = Date.now();
    await collect(s.svc.ask(s.lessonId, anchor, 'why?').events);
    expect(Date.now() - t0).toBeLessThan(60);
    await s.svc.pendingGists();
  });

  it('gist failure leaves the side question usable', async () => {
    const s = setup((o, n) => (isGist(o) ? [{ type: 'error', error: 'failed', message: 'boom' }] : doneEv(`answer ${n}`, `fork${n}`)));
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    await expect(s.svc.pendingGists()).resolves.toBeUndefined();
    const sq = s.repo.listSideQuestions(s.lessonId).find((q) => q.id === sideQuestion.id)!;
    expect(sq.gist).toBeNull();
    expect(sq.status).toBe('done');
    await collect(s.svc.followUp(sq.id, 'more'));
    await s.svc.pendingGists();
    expect(s.repo.listSideTurns(sq.id)).toHaveLength(4);
  });

  it('ask with an error marks status error and stores no assistant turn', async () => {
    const s = setup(() => [{ type: 'error', error: 'failed', message: 'x' }]);
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    const sq = s.repo.listSideQuestions(s.lessonId)[0];
    expect(sq.id).toBe(sideQuestion.id);
    expect(sq.status).toBe('error');
    expect(s.repo.listSideTurns(sq.id).map((t) => t.role)).toEqual(['user']);
  });

  it('followUp resumes the fork and resets delivery to question_only', async () => {
    const s = setup(std);
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    await s.svc.pendingGists();
    s.repo.updateSideQuestion(sideQuestion.id, { delivery: 'gist' });
    const n = s.calls.length;
    await collect(s.svc.followUp(sideQuestion.id, 'and then?'));
    await s.svc.pendingGists();
    expect(s.calls[n]).toMatchObject({ resume: 'fork1', prompt: 'and then?', appendSystemPrompt: TEACHER_SYSTEM, tools: 'web' });
    expect(s.calls[n].fork).toBeUndefined();
    const sq = s.repo.listSideQuestions(s.lessonId)[0];
    expect(sq.delivery).toBe('question_only');
    expect(s.repo.listSideTurns(sq.id).map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('followUp leaves delivery alone when it was not gist', async () => {
    const s = setup(std);
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    s.repo.updateSideQuestion(sideQuestion.id, { delivery: 'none' });
    await collect(s.svc.followUp(sideQuestion.id, 'more'));
    await s.svc.pendingGists();
    expect(s.repo.listSideQuestions(s.lessonId)[0].delivery).toBe('none');
  });

  it('followUp leaves question_only delivery unchanged and recovers an errored pin', async () => {
    const s = setup((o, n) => (isGist(o) ? doneEv('g', 'g') : doneEv(`answer ${n}`, `fork${n}`)));
    const sq = s.repo.createSideQuestion(s.lessonId, anchor, 'q');
    s.repo.updateSideQuestion(sq.id, { status: 'error', delivery: 'question_only' });
    await collect(s.svc.followUp(sq.id, 'again'));
    await s.svc.pendingGists();
    const after = s.repo.listSideQuestions(s.lessonId)[0];
    expect(after.delivery).toBe('question_only');
    expect(after.status).toBe('done');
    expect(after.gist).toBe('g');
  });

  it('a stale slow gist does not overwrite a newer one', async () => {
    let gistN = 0;
    const s = setup(
      (o, n) => (isGist(o) ? doneEv(`gist ${o.prompt.includes('more') ? 'second' : 'first'}`, 'g') : doneEv(`answer ${n}`, `fork${n}`)),
      (o) => (isGist(o) && ++gistN === 1 ? 120 : 0),
    );
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    await collect(s.svc.followUp(sideQuestion.id, 'more'));
    await s.svc.pendingGists();
    expect(s.repo.listSideQuestions(s.lessonId)[0].gist).toBe('gist second');
  });

  it('two asks run concurrently', async () => {
    const s = setup(std, (o) => (isGist(o) ? 0 : 60));
    const t0 = Date.now();
    const a = s.svc.ask(s.lessonId, anchor, 'q1');
    const b = s.svc.ask(s.lessonId, anchor, 'q2');
    await Promise.all([collect(a.events), collect(b.events)]);
    expect(Date.now() - t0).toBeLessThan(110);
    expect(s.repo.listSideQuestions(s.lessonId).map((q) => q.status)).toEqual(['done', 'done']);
    await s.svc.pendingGists();
  });

  it('ask works while a lesson turn is in flight', async () => {
    const s = setup((o, n) => (isGist(o) ? doneEv('g', 'g') : o.fork ? doneEv('side answer', 'fk') : doneEv('lesson reply', 'LS')), (o) => (o.fork || isGist(o) ? 0 : 150));
    const lessons = createLessonService({ repo: s.repo, runner: s.runner });
    const turn = collect(lessons.sendTurn(s.lessonId, 'next'));
    await sleep(10);
    const t0 = Date.now();
    await collect(s.svc.ask(s.lessonId, anchor, 'why?').events);
    expect(Date.now() - t0).toBeLessThan(100);
    expect(s.repo.listSideQuestions(s.lessonId)[0].status).toBe('done');
    await turn;
    await s.svc.pendingGists();
  });

  it('setState persists open/collapsed/closed', () => {
    const s = setup(std);
    const sq = s.repo.createSideQuestion(s.lessonId, anchor, 'q');
    for (const st of ['collapsed', 'closed', 'open'] as const) {
      expect(s.svc.setState(sq.id, st).state).toBe(st);
      expect(s.repo.listSideQuestions(s.lessonId)[0].state).toBe(st);
    }
    expect(() => s.svc.setState('nope', 'open')).toThrow(NotFoundError);
  });

  it('missing lesson session → rebuilt for the fork', async () => {
    const s = setup((o, n) => {
      if (isGist(o)) return doneEv('g', 'g');
      if (o.resume) return [{ type: 'error', error: 'session_missing', message: 'gone' }];
      return doneEv('rebuilt answer', 'fresh1');
    });
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    const evs = await collect(events);
    expect(evs.at(-1)).toMatchObject({ type: 'done', text: 'rebuilt answer' });
    const fresh = s.calls.find((c) => !c.resume && !isGist(c))!;
    expect(fresh.prompt).toContain('<prior_lesson>');
    expect(fresh.prompt).toContain('why?');
    expect(fresh.fork).toBeUndefined();
    expect(s.repo.listSideQuestions(s.lessonId)[0].claudeSessionId).toBe('fresh1');
    expect(s.repo.getLesson(s.lessonId)!.claudeSessionId).toBe('LS');
    expect(sideQuestion.id).toBeTruthy();
    await s.svc.pendingGists();
  });

  it('ask with no lesson session runs fresh seeded with the transcript', async () => {
    const s = setup(std, undefined, null);
    await collect(s.svc.ask(s.lessonId, anchor, 'why?').events);
    await s.svc.pendingGists();
    expect(s.calls[0].resume).toBeUndefined();
    expect(s.calls[0].fork).toBeUndefined();
    expect(s.calls[0].prompt).toContain('<prior_lesson>');
    expect(s.calls[0].prompt).toContain('the borrow checker rules');
    expect(s.calls[0].prompt).toContain('why?');
    expect(s.repo.getLesson(s.lessonId)!.claudeSessionId).toBeNull();
  });

  it('followUp rebuild includes the lesson transcript and prior side thread', async () => {
    let missing = false;
    const s = setup((o, n) => {
      if (isGist(o)) return doneEv('g', 'g');
      if (missing && o.resume) return [{ type: 'error', error: 'session_missing', message: 'gone' }];
      return doneEv(`answer ${n}`, `fork${n}`);
    });
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    await s.svc.pendingGists();
    missing = true;
    await collect(s.svc.followUp(sideQuestion.id, 'follow text'));
    const fresh = s.calls.filter((c) => !c.resume && !isGist(c)).at(-1)!;
    expect(fresh.prompt).toContain('<prior_lesson>');
    expect(fresh.prompt).toContain('<prior_side_thread>');
    expect(fresh.prompt).toContain('borrow checker');
    expect(fresh.prompt).toContain('why?');
    expect(fresh.prompt).toContain('answer 1');
    expect(fresh.prompt.endsWith('follow text')).toBe(true);
    expect(fresh.prompt.match(/follow text/g)).toHaveLength(1);
    await s.svc.pendingGists();
  });

  it('followUp: busy on same pin, concurrent on different pins, not found', async () => {
    const s = setup(std, (o) => (isGist(o) || !o.resume || o.fork ? 0 : 60));
    const a = s.svc.ask(s.lessonId, anchor, 'q1'); await collect(a.events);
    const b = s.svc.ask(s.lessonId, anchor, 'q2'); await collect(b.events);
    await s.svc.pendingGists();
    const f1 = s.svc.followUp(a.sideQuestion.id, 'x');
    expect(() => s.svc.followUp(a.sideQuestion.id, 'y')).toThrow(BusyError);
    const f2 = s.svc.followUp(b.sideQuestion.id, 'z');
    await Promise.all([collect(f1), collect(f2)]);
    await s.svc.pendingGists();
    expect(() => s.svc.followUp(a.sideQuestion.id, 'again')).not.toThrow();
    expect(() => s.svc.followUp('nope', 'x')).toThrow(NotFoundError);
    await s.svc.pendingGists();
  });

  it('runs persist even if the consumer stops reading', async () => {
    const s = setup(std);
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    const it = events[Symbol.asyncIterator]();
    await it.next(); await it.return?.();
    await sleep(30);
    await s.svc.pendingGists();
    const sq = s.repo.listSideQuestions(s.lessonId)[0];
    expect(sq.id).toBe(sideQuestion.id);
    expect(sq.status).toBe('done');
    expect(sq.gist).toBe('the gist');
  });

  it('ask on unknown lesson throws NotFoundError', () => {
    const s = setup(std);
    expect(() => s.svc.ask('nope', anchor, 'q')).toThrow(NotFoundError);
  });

  it('construction marks side questions left answering by a previous process as failed', () => {
    const repo = createRepo(openDb(':memory:'));
    const lesson = repo.createLesson('T');
    const stuck = repo.createSideQuestion(lesson.id, anchor, 'q1');
    const fine = repo.createSideQuestion(lesson.id, anchor, 'q2');
    repo.updateSideQuestion(fine.id, { status: 'done' });
    createSideService({ repo, runner: delayingRunner(std).runner });
    const byId = Object.fromEntries(repo.listSideQuestions(lesson.id).map((q) => [q.id, q.status]));
    expect(byId).toEqual({ [stuck.id]: 'error', [fine.id]: 'done' });
  });

  it('followUp: status is answering while it runs, then done', async () => {
    const s = setup(std, (o) => (o.resume === 'fork1' ? 40 : 0));
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    await s.svc.pendingGists();
    const f = collect(s.svc.followUp(sideQuestion.id, 'more'));
    expect(s.repo.listSideQuestions(s.lessonId)[0].status).toBe('answering');
    await f;
    expect(s.repo.listSideQuestions(s.lessonId)[0].status).toBe('done');
    await s.svc.pendingGists();
  });

  it('followUp failure marks the pin error and keeps the unanswered question; a retry recovers it', async () => {
    let fail = true;
    const s = setup((o, n) => (isGist(o) ? doneEv('g', 'g') : o.resume === 'fork1' && fail ? [{ type: 'error', error: 'failed', message: 'x' }] : doneEv(`answer ${n}`, `fork${n}`)));
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    await s.svc.pendingGists();
    const ev = await collect(s.svc.followUp(sideQuestion.id, 'more'));
    expect(ev.at(-1)!.type).toBe('error');
    expect(s.repo.listSideQuestions(s.lessonId)[0].status).toBe('error');
    expect(s.repo.listSideTurns(sideQuestion.id).map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
    fail = false;
    await collect(s.svc.followUp(sideQuestion.id, 'more'));
    await s.svc.pendingGists();
    expect(s.repo.listSideQuestions(s.lessonId)[0].status).toBe('done');
  });

  it('followUp rebuild frames the run as a side answer, not a lesson turn', async () => {
    let missing = false;
    const s = setup((o, n) => (isGist(o) ? doneEv('g', 'g') : missing && o.resume ? [{ type: 'error', error: 'session_missing', message: 'gone' }] : doneEv(`answer ${n}`, `fork${n}`)));
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    await s.svc.pendingGists();
    missing = true;
    await collect(s.svc.followUp(sideQuestion.id, 'follow text'));
    const fresh = s.calls.filter((c) => !c.resume && !isGist(c)).at(-1)!;
    expect(fresh.prompt.endsWith(SIDE_FOLLOWUP_FRAMING + 'follow text')).toBe(true);
    expect(fresh.prompt).toContain('do not emit any <step-done/> marker');
    expect(fresh.prompt.indexOf('</prior_side_thread>')).toBeLessThan(fresh.prompt.indexOf(SIDE_FOLLOWUP_FRAMING));
    await s.svc.pendingGists();
  });

  it('ensureGists regenerates a missing gist for done side questions only, once at a time', async () => {
    const s = setup(std, (o) => (isGist(o) ? 30 : 0));
    const done1 = s.repo.createSideQuestion(s.lessonId, anchor, 'q1');
    s.repo.addSideTurn(done1.id, 'user', 'q1');
    s.repo.addSideTurn(done1.id, 'assistant', 'a1');
    s.repo.updateSideQuestion(done1.id, { status: 'done' });
    const failed = s.repo.createSideQuestion(s.lessonId, anchor, 'q2');
    s.repo.updateSideQuestion(failed.id, { status: 'error' });
    const has = s.repo.createSideQuestion(s.lessonId, anchor, 'q3');
    s.repo.updateSideQuestion(has.id, { status: 'done', gist: 'kept' });
    s.svc.ensureGists(s.lessonId);
    s.svc.ensureGists(s.lessonId); // in flight: not started twice
    await s.svc.pendingGists();
    expect(s.calls.filter(isGist)).toHaveLength(1);
    const byId = Object.fromEntries(s.repo.listSideQuestions(s.lessonId).map((q) => [q.id, q.gist]));
    expect(byId).toEqual({ [done1.id]: 'the gist', [failed.id]: null, [has.id]: 'kept' });
    s.svc.ensureGists(s.lessonId);
    await s.svc.pendingGists();
    expect(s.calls.filter(isGist)).toHaveLength(1);
  });

  it('side questions include code_runs without marking them', async () => {
    const s = setup(std);
    const m = s.repo.addMessage(s.lessonId, 'teacher', '```python\nprint(1)\n```');
    s.repo.startCell(s.lessonId, { kind: 'lesson', messageId: m.id, index: 0 }, 'h', 'print(1)');
    s.repo.finishCell(m.id, 0, { status: 'ok', output: [{ type: 'stdout', text: 'one' }], durationMs: 1, installs: [] });
    const { events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    expect(s.calls[0].prompt).toContain('<code_runs>\nBlock 1 (as written): ok\n  output: one\n</code_runs>');
    expect(s.repo.getCell(m.id, 0)!.reported).toBe(false);
    await s.svc.pendingGists();
  });
});

describe('side questions on a paper', () => {
  const paper = { id: 'pp', arxivId: '1', version: 1, title: 'P', authors: [], published: '', abstract: '', url: '', hasSource: false, pages: 2, fetchedAt: 1 , origin: 'arxiv' as const, fileName: null};
  const text = { source: null, pages: ['1 Introduction\nWe replace the softmax with a thing.\n', 'more'] };
  const pa = { kind: 'paper' as const, paperId: 'pp', page: 1, exact: 'We replace the softmax', prefix: '', suffix: '' };
  function psetup(paperText: (id: string) => typeof text | null = () => text, currentStep = 1) {
    const repo = createRepo(openDb(':memory:'));
    repo.putPaper(paper);
    const { runner, calls } = delayingRunner(std);
    const lesson = repo.createLesson('P');
    repo.setLessonPaper(lesson.id, 'pp');
    const outline = [{ id: 'a', title: 'A', done: true }, { id: 'b', title: 'B', done: false }];
    repo.updateLesson(lesson.id, { outline, currentStep, claudeSessionId: 'LS' });
    return { repo, calls, lessonId: lesson.id, outline, svc: createSideService({ repo, runner, paperText }) };
  }
  it('stores the current step, prompts with page and section, uses PAPER_SYSTEM', async () => {
    const s = psetup();
    const { sideQuestion, events } = s.svc.ask(s.lessonId, pa, 'why?');
    await collect(events);
    expect(sideQuestion.stepId).toBe('b');
    expect(s.calls[0].prompt).toContain('on page 1 (section 1 Introduction) of the paper: «We replace the softmax');
    expect(s.calls[0].appendSystemPrompt).toBe(PAPER_SYSTEM);
    await collect(s.svc.followUp(sideQuestion.id, 'more?'));
    expect(s.calls.find((c) => c.prompt === 'more?')!.appendSystemPrompt).toBe(PAPER_SYSTEM);
  });
  it('uses the last step past the end, null with no outline, and never changes the outline', async () => {
    const s = psetup(() => text, 5);
    const r = s.svc.ask(s.lessonId, pa, 'q');
    await collect(r.events);
    expect(r.sideQuestion.stepId).toBe('b');
    const l = s.repo.getLesson(s.lessonId)!;
    expect(l.outline).toEqual(s.outline);
    expect(l.currentStep).toBe(5);
    const e = psetup();
    e.repo.updateLesson(e.lessonId, { outline: [], currentStep: 0 });
    const r2 = e.svc.ask(e.lessonId, pa, 'q');
    await collect(r2.events);
    expect(r2.sideQuestion.stepId).toBeNull();
  });
  it('works without paper text (no section)', async () => {
    const s = psetup(() => null);
    await collect(s.svc.ask(s.lessonId, pa, 'q').events);
    expect(s.calls[0].prompt).toContain('on page 1 of the paper: «We replace the softmax');
  });
  it('message anchor stores null stepId and keeps its prompt', async () => {
    const s = setup(std);
    const { sideQuestion, events } = s.svc.ask(s.lessonId, anchor, 'why?');
    await collect(events);
    expect(sideQuestion.stepId).toBeNull();
    expect(s.calls[0].prompt).toContain(sideQuestionPrompt(anchor, 'why?'));
  });
});

describe('side questions on code', () => {
  it('files under the current step and prompts with the lines', async () => {
    const s = setup(std);
    const gh = { id: 'a__b@0123456789ab', machine: 'local', owner: 'a', name: 'b', ref: null, sha: '0123456789ab', subpath: '', dir: '/d',
      description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
    s.repo.putRepo(gh);
    s.repo.setLessonRepo(s.lessonId, gh);
    const a = { kind: 'code' as const, repoId: gh.id, path: 'src/x.ts', startLine: 2, endLine: 4, exact: 'let x', prefix: '', suffix: '' };
    const { sideQuestion, events } = s.svc.ask(s.lessonId, a, 'why?');
    await collect(events);
    expect(sideQuestion.stepId).toBe('b');
    expect(s.calls[0].prompt).toContain('lines 2\u20134 of src/x.ts in the repository: «let x»');
    expect(s.calls[0].appendSystemPrompt).toBe(REPO_SYSTEM);
    await s.svc.pendingGists();
  });
});
