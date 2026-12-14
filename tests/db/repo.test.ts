import { describe, it, expect, vi, afterEach } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';

afterEach(() => vi.useRealTimers());

const mk = () => createRepo(openDb(':memory:'));

describe('repo', () => {
  it('creates and lists lessons newest first', () => {
    vi.useFakeTimers();
    const repo = mk();
    vi.setSystemTime(1000);
    const a = repo.createLesson('A');
    vi.setSystemTime(2000);
    const b = repo.createLesson('B');
    expect(repo.listLessons().map((l) => l.id)).toEqual([b.id, a.id]);
    vi.setSystemTime(3000);
    repo.updateLesson(a.id, { title: 'A2' });
    expect(repo.listLessons().map((l) => l.id)).toEqual([a.id, b.id]);
    vi.setSystemTime(4000);
    repo.addMessage(b.id, 'user', 'hi');
    expect(repo.listLessons()[0].id).toBe(b.id);
    expect(repo.getLesson(a.id)?.title).toBe('A2');
  });

  it('message seq increments per lesson and keeps sentContent', () => {
    const repo = mk();
    const a = repo.createLesson('A');
    const b = repo.createLesson('B');
    const m1 = repo.addMessage(a.id, 'user', 'shown', 'sent');
    const m2 = repo.addMessage(a.id, 'teacher', 'reply');
    const m3 = repo.addMessage(b.id, 'user', 'x');
    expect([m1.seq, m2.seq, m3.seq]).toEqual([1, 2, 1]);
    const list = repo.listMessages(a.id);
    expect(list.map((m) => m.content)).toEqual(['shown', 'reply']);
    expect(list[0].sentContent).toBe('sent');
    expect(list[1].sentContent).toBeNull();
  });

  it('side question defaults: open, answering, delivery none', () => {
    const repo = mk();
    const l = repo.createLesson('A');
    const sq = repo.createSideQuestion(l.id, { messageId: 'm', exact: 'e', prefix: 'p', suffix: 's' }, 'why?');
    expect(sq).toMatchObject({ state: 'open', status: 'answering', delivery: 'none', gist: null, claudeSessionId: null, question: 'why?' });
    expect(repo.listSideQuestions(l.id)).toHaveLength(1);
    const t1 = repo.addSideTurn(sq.id, 'user', 'why?');
    const t2 = repo.addSideTurn(sq.id, 'assistant', 'because');
    expect([t1.seq, t2.seq]).toEqual([1, 2]);
    expect(repo.listSideTurns(sq.id).map((t) => t.content)).toEqual(['why?', 'because']);
  });

  it('updateSideQuestion persists gist and delivery', () => {
    const repo = mk();
    const l = repo.createLesson('A');
    const sq = repo.createSideQuestion(l.id, { messageId: 'm', exact: 'e', prefix: '', suffix: '' }, 'q');
    repo.updateSideQuestion(sq.id, { gist: 'g', delivery: 'gist', status: 'done', state: 'collapsed', claudeSessionId: 's1' });
    expect(repo.listSideQuestions(l.id)[0]).toMatchObject({ gist: 'g', delivery: 'gist', status: 'done', state: 'collapsed', claudeSessionId: 's1' });
  });

  it('anchor and outline round-trip as objects', () => {
    const repo = mk();
    const l = repo.createLesson('A');
    const outline = [{ id: 'a', title: 'One', done: true }, { id: 'b', title: 'Two', done: false }];
    repo.updateLesson(l.id, { outline, currentStep: 1, claudeSessionId: 'abc' });
    expect(repo.getLesson(l.id)).toMatchObject({ outline, currentStep: 1, claudeSessionId: 'abc' });
    const anchor = { messageId: 'm1', exact: 'x "y"', prefix: 'a', suffix: 'b' };
    const sq = repo.createSideQuestion(l.id, anchor, 'q');
    expect(repo.listSideQuestions(l.id)[0].anchor).toEqual(anchor);
    expect(sq.anchor).toEqual(anchor);
  });
});

describe('repo notes', () => {
  const base = (lessonId: string) => ({ lessonId, stepId: 's1', body: 'B', margins: { x: 'm' }, status: 'draft' as const, basedOn: 'h1', generation: 1 });

  it('putNote inserts at generation 0 and increments the generation', () => {
    const repo = mk();
    const l = repo.createLesson('L');
    expect(repo.getNotes(l.id)).toEqual([]);
    expect(repo.putNote(base(l.id), 0)).toBe(true);
    const [n] = repo.getNotes(l.id);
    expect(n).toMatchObject({ lessonId: l.id, stepId: 's1', body: 'B', margins: { x: 'm' }, status: 'draft', basedOn: 'h1', generation: 1 });
    expect(typeof n.updatedAt).toBe('number');
    expect(repo.putNote({ ...base(l.id), body: 'C', status: 'final', basedOn: 'h2' }, 1)).toBe(true);
    expect(repo.getNotes(l.id)[0]).toMatchObject({ body: 'C', status: 'final', basedOn: 'h2', generation: 2 });
  });

  it('putNote refuses a stale generation and keeps the stored note', () => {
    const repo = mk();
    const l = repo.createLesson('L');
    repo.putNote(base(l.id), 0);
    expect(repo.putNote({ ...base(l.id), body: 'stale' }, 0)).toBe(false);
    expect(repo.getNotes(l.id)[0]).toMatchObject({ body: 'B', generation: 1 });
  });

  it('setSegments stores segments on a message', () => {
    const repo = mk();
    const l = repo.createLesson('L');
    const m = repo.addMessage(l.id, 'teacher', 'hello');
    expect(m.segments).toBeNull();
    repo.setSegments(m.id, [{ stepId: 'a', start: 0, end: 5 }]);
    expect(repo.listMessages(l.id)[0].segments).toEqual([{ stepId: 'a', start: 0, end: 5 }]);
  });
});
