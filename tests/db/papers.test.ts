import { describe, it, expect } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { isPaperAnchor, type Paper } from '@/lib/types';

const paper = (over: Partial<Paper> = {}): Paper => ({
  id: '1706.03762v7', arxivId: '1706.03762', version: 7, title: 'Attention Is All You Need',
  authors: ['A. Vaswani', 'N. Shazeer'], published: '2017-06-12', abstract: 'abs', url: 'https://arxiv.org/abs/1706.03762v7',
  hasSource: true, pages: 15, fetchedAt: 123, origin: 'arxiv', fileName: null, ...over,
});
const setup = () => { const db = openDb(':memory:'); return { db, repo: createRepo(db) }; };

describe('papers repo', () => {
  it('round-trips a paper, with authors as an array and hasSource as a boolean', () => {
    const { repo } = setup();
    repo.putPaper(paper());
    expect(repo.getPaper('1706.03762v7')).toEqual(paper());
    repo.putPaper(paper({ hasSource: false, title: 'T2' }));
    expect(repo.getPaper('1706.03762v7')).toEqual(paper({ hasSource: false, title: 'T2' }));
    expect(repo.getPaper('nope')).toBeNull();
  });

  it('latestStoredPaper returns the highest version', () => {
    const { repo } = setup();
    repo.putPaper(paper({ id: '1706.03762v1', version: 1 }));
    repo.putPaper(paper({ id: '1706.03762v3', version: 3 }));
    repo.putPaper(paper({ id: '1706.03762v2', version: 2 }));
    expect(repo.latestStoredPaper('1706.03762')!.id).toBe('1706.03762v3');
    expect(repo.latestStoredPaper('0000.0000')).toBeNull();
  });

  it('lessonPaper is null for a topic lesson; deleting the lesson cascades', () => {
    const { db, repo } = setup();
    const topic = repo.createLesson('Topic');
    expect(repo.lessonPaper(topic.id)).toBeNull();
    const l = repo.createLesson('Paper');
    repo.putPaper(paper());
    repo.setLessonPaper(l.id, '1706.03762v7');
    expect(repo.lessonPaper(l.id)).toEqual(paper());
    db.prepare('DELETE FROM lessons WHERE id = ?').run(l.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM lesson_papers').get()).toEqual({ n: 0 });
    expect(repo.getPaper('1706.03762v7')).not.toBeNull();
  });

  it('stores the step of a side question and still round-trips a message anchor', () => {
    const { repo } = setup();
    const l = repo.createLesson('X');
    const anchor = { messageId: 'm1', exact: 'e', prefix: 'p', suffix: 's' };
    const a = repo.createSideQuestion(l.id, anchor, 'q', 'abc');
    expect(a.stepId).toBe('abc');
    expect(a.anchor).toEqual(anchor);
    expect(repo.createSideQuestion(l.id, anchor, 'q2').stepId).toBeNull();
    const pa = { kind: 'paper' as const, paperId: 'p', page: 2, exact: 'e', prefix: '', suffix: '' };
    const b = repo.createSideQuestion(l.id, pa, 'q3', null);
    expect(b.anchor).toEqual(pa);
    expect(isPaperAnchor(b.anchor)).toBe(true);
    expect(isPaperAnchor(anchor)).toBe(false);
  });

  it('carries glance in extras', () => {
    const { repo } = setup();
    const l = repo.createLesson('X');
    expect(repo.putExtras({ lessonId: l.id, keyIdeas: 'k', review: 'r', basedOn: 'b' }, 0)).toBe(true);
    expect(repo.getExtras(l.id)!.glance).toBe('');
    expect(repo.putExtras({ lessonId: l.id, keyIdeas: 'k', review: 'r', basedOn: 'b', glance: 'g' }, 1)).toBe(true);
    expect(repo.getExtras(l.id)!.glance).toBe('g');
  });

  it('carries paper position in the view', () => {
    const { repo } = setup();
    const l = repo.createLesson('X');
    repo.putView(l.id, { messageId: null, offset: 0.2, mode: 'lesson', seenMessageId: null });
    expect(repo.getView(l.id)).toMatchObject({ paperPage: null, paperOffset: 0 });
    repo.putView(l.id, { messageId: null, offset: 0.2, mode: 'lesson', seenMessageId: null, paperPage: 4, paperOffset: 0.5 });
    expect(repo.getView(l.id)).toMatchObject({ paperPage: 4, paperOffset: 0.5 });
  });
});
