import { describe, it, expect, afterEach } from 'vitest';
import { NotFoundError } from '@/lib/lesson/service';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { POST } from '@/app/api/lessons/route';
import { GET as getLesson } from '@/app/api/lessons/[id]/route';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });
const post = (body: unknown) => POST(new Request('http://127.0.0.1:3000/api/lessons', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
const paper = { id: '1706.03762v7', arxivId: '1706.03762', version: 7, title: 'T', authors: ['A'], published: '2017-06-12', abstract: 'a', url: 'u', hasSource: true, pages: 1, fetchedAt: 1 };

function setup() {
  const repo = createRepo(openDb(':memory:'));
  repo.putPaper(paper);
  const started: unknown[][] = [];
  g.__lerna = { repo, lessons: {
    isBusy: () => false,
    startLesson: (...a: unknown[]) => { started.push(['topic', ...a]); return { lesson: repo.createLesson('x'), events: (async function* () {})() }; },
    startPaperLesson: (...a: unknown[]) => { started.push(['paper', ...a]); return { lesson: repo.createLesson('p'), events: (async function* () {})() }; },
  } };
  return { repo, started };
}

describe('POST /api/lessons', () => {
  it('requires exactly one of topic and paperId', async () => {
    setup();
    for (const b of [{}, { topic: 'a', paperId: paper.id }, { topic: ' ' }, { paperId: '' }]) {
      const res = await post(b);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('topic or paperId required');
    }
  });
  it('unknown paper is 400', async () => {
    setup();
    const res = await post({ paperId: 'nope' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('paper not found');
  });
  it('paper row without text on disk is 400, not 500', async () => {
    const { repo } = setup();
    (g.__lerna as { lessons: Record<string, unknown> }).lessons.startPaperLesson = () => { throw new NotFoundError('Paper'); };
    void repo;
    const res = await post({ paperId: paper.id });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('paper not found');
  });
  it('starts a paper lesson', async () => {
    const { started } = setup();
    const res = await post({ paperId: paper.id });
    expect(res.status).toBe(200);
    await res.text();
    expect(started[0].slice(0, 2)).toEqual(['paper', paper.id]);
  });
  it('GET lesson includes the paper', async () => {
    const { repo } = setup();
    const l = repo.createLesson('p');
    repo.setLessonPaper(l.id, paper.id);
    const body = await (await getLesson(new Request('http://x'), { params: Promise.resolve({ id: l.id }) })).json();
    expect(body.paper.id).toBe(paper.id);
    const l2 = repo.createLesson('q');
    expect((await (await getLesson(new Request('http://x'), { params: Promise.resolve({ id: l2.id }) })).json()).paper).toBeNull();
  });
});
