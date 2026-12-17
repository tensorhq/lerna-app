import { describe, it, expect, afterEach } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { buildNotesSections } from '@/lib/notes/sections';
import { GET as getNotes } from '@/app/api/lessons/[id]/notes/route';
import { PUT as putOutline } from '@/app/api/lessons/[id]/outline/route';
import type { Lesson, Note } from '@/lib/types';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });

const lesson = (outline: Lesson['outline']): Lesson =>
  ({ id: 'L', title: 'T', outline, currentStep: 0, claudeSessionId: null, createdAt: 0, updatedAt: 0, bookId: 'B', positionInBook: 0 });
const note = (stepId: string, body: string, status: Note['status'] = 'draft'): Note =>
  ({ lessonId: 'L', stepId, body, margins: { s1: 'short' }, status, basedOn: 'h', generation: 1, updatedAt: 1 });

describe('buildNotesSections', () => {
  it('follows outline order, leaves out deleted steps, and marks stale/updating', () => {
    const l = lesson([
      { id: 'b', title: 'Second first', done: true },
      { id: 'a', title: 'First second', done: false },
      { id: 'c', title: 'Untaught', done: false },
    ]);
    const notes = [note('a', 'A body'), note('b', 'B body', 'final'), note('gone', 'deleted step')];
    const s = buildNotesSections(l, notes, ['a'], ['b']);
    expect(s.map((x) => x.stepId)).toEqual(['b', 'a', 'c']);
    expect(s[0]).toEqual({ stepId: 'b', title: 'Second first', index: 0, done: true, body: 'B body',
      margins: { s1: 'short' }, status: 'final', stale: false, updating: true });
    expect(s[1]).toMatchObject({ index: 1, body: 'A body', status: 'draft', stale: true, updating: false });
    expect(s[2]).toEqual({ stepId: 'c', title: 'Untaught', index: 2, done: false, body: null,
      margins: {}, status: null, stale: false, updating: false });
  });
});

describe('GET /api/lessons/[id]/notes', () => {
  it('builds sections from the repo and the notes service', async () => {
    const repo = createRepo(openDb(':memory:'));
    const l = repo.createLesson('Topic');
    repo.updateLesson(l.id, { outline: [{ id: 'x', title: 'X', done: false }, { id: 'y', title: 'Y', done: false }], currentStep: 0 });
    const sq = repo.createSideQuestion(l.id, { messageId: 'm', exact: 'e', prefix: '', suffix: '' }, 'Why?');
    repo.putNote({ lessonId: l.id, stepId: 'y', body: `Y {{side:${sq.id}}}`, margins: { [sq.id]: 'Because.' },
      status: 'draft', basedOn: 'h', generation: 1 }, 0);
    g.__lerna = { repo, notes: { staleSteps: () => ['y'], updating: () => ['x'] } };
    const res = await getNotes(new Request('http://127.0.0.1/x'), { params: Promise.resolve({ id: l.id }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sections.map((s: any) => [s.stepId, s.body, s.stale, s.updating])).toEqual([
      ['x', null, false, true],
      ['y', `Y {{side:${sq.id}}}`, true, false],
    ]);
    expect(body.questions).toEqual({ [sq.id]: 'Why?' });
  });

  it('returns the citation for a paper lesson, requests stale end matter, and null otherwise', async () => {
    const repo = createRepo(openDb(':memory:'));
    const l = repo.createLesson('Paper');
    const plain = repo.createLesson('Plain');
    repo.putPaper({ id: '1706.03762v7', arxivId: '1706.03762', version: 7, title: 'Attention Is All You Need.', authors: ['Ashish Vaswani', 'Noam Shazeer'],
      published: '2017-06-12', abstract: '', url: 'https://arxiv.org/abs/1706.03762v7', hasSource: false, pages: 3, fetchedAt: 1 , origin: 'arxiv', fileName: null});
    repo.setLessonPaper(l.id, '1706.03762v7');
    const requested: string[] = [];
    let stale = true;
    g.__lerna = { repo, notes: { staleSteps: () => [], updating: () => [], extrasStale: () => stale, extrasUpdating: () => true,
      requestExtras: (id: string) => { requested.push(id); } } };
    const call = (id: string) => getNotes(new Request('http://127.0.0.1/x'), { params: Promise.resolve({ id }) }).then((r) => r.json());
    expect((await call(l.id)).paper).toEqual({ citation: 'Vaswani and Shazeer (2017). Attention Is All You Need. arXiv:1706.03762v7.',
      url: 'https://arxiv.org/abs/1706.03762v7', glance: null, updating: true });
    expect(requested).toEqual([l.id]);
    repo.putExtras({ lessonId: l.id, keyIdeas: 'k', review: 'r', glance: '**Problem:** p', basedOn: 'h' }, 0);
    stale = false;
    expect((await call(l.id)).paper.glance).toBe('**Problem:** p');
    expect(requested).toEqual([l.id]);
    expect((await call(plain.id)).paper).toBeNull();
    expect(requested).toEqual([l.id]);
  });

  it('returns the repo citation for a repo lesson (paper null), and requests stale end matter', async () => {
    const repo = createRepo(openDb(':memory:'));
    const l = repo.createLesson('Repo');
    const gh = { id: 'a__b@0123456789ab', machine: 'local', owner: 'a', name: 'b', ref: null, sha: '0123456789abcdef', subpath: '', dir: '/d',
      description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
    repo.putRepo(gh);
    repo.setLessonRepo(l.id, gh);
    const requested: string[] = [];
    g.__lerna = { repo, notes: { staleSteps: () => [], updating: () => [], extrasStale: () => true, extrasUpdating: () => false,
      requestExtras: (id: string) => { requested.push(id); } } };
    const body = await getNotes(new Request('http://127.0.0.1/x'), { params: Promise.resolve({ id: l.id }) }).then((r) => r.json());
    expect(body.paper).toBeNull();
    expect(body.repo).toEqual({ citation: 'a/b at 0123456789ab', url: 'https://github.com/a/b/tree/0123456789abcdef', glance: null, updating: true });
    expect(requested).toEqual([l.id]);
  });

  it('404s for an unknown lesson', async () => {
    g.__lerna = { repo: createRepo(openDb(':memory:')), notes: { staleSteps: () => [], updating: () => [] } };
    const res = await getNotes(new Request('http://127.0.0.1/x'), { params: Promise.resolve({ id: 'nope' }) });
    expect(res.status).toBe(404);
  });
});

describe('PUT /api/lessons/[id]/outline', () => {
  const put = (id: string) => putOutline(
    new Request('http://127.0.0.1/x', { method: 'PUT', body: JSON.stringify({ outline: [{ id: 'a', title: 'A', done: true }], currentStep: 1 }) }),
    { params: Promise.resolve({ id }) });

  it('requests a notes update after saving the plan, and a throwing request does not break the response', async () => {
    const requested: string[] = [];
    g.__lerna = {
      lessons: { setOutline: (id: string) => ({ id }) },
      notes: { request: (id: string) => { requested.push(id); throw new Error('boom'); } },
    };
    const res = await put('L');
    expect(res.status).toBe(200);
    expect(requested).toEqual(['L']);
  });
});
