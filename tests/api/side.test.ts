import { describe, it, expect, afterEach } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { POST as postSide } from '@/app/api/lessons/[id]/side/route';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body: unknown) =>
  new Request('http://127.0.0.1:3000/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const paper = { id: 'pp', arxivId: '1', version: 1, title: 'P', authors: [], published: '', abstract: '', url: '', hasSource: false, pages: 3, fetchedAt: 1 };
const pa = { kind: 'paper', paperId: 'pp', page: 2, exact: 'softmax', prefix: 'a ', suffix: ' b' };

function setup(withPaper = true) {
  const repo = createRepo(openDb(':memory:'));
  repo.putPaper(paper);
  const l = repo.createLesson('T');
  if (withPaper) repo.setLessonPaper(l.id, 'pp');
  const asked: unknown[] = [];
  const side = { ask: (id: string, anchor: unknown, q: string) => { asked.push({ id, anchor, q }); return { sideQuestion: { id: 'sq1' }, events: (async function* () { /* none */ })() }; } };
  g.__lerna = { repo, side };
  return { l, asked };
}

describe('POST side with a paper anchor', () => {
  it('accepts a valid anchor', async () => {
    const { l, asked } = setup();
    const res = await postSide(req({ anchor: pa, question: 'why?' }), ctx(l.id));
    expect(res.status).toBe(200);
    expect(asked[0]).toMatchObject({ anchor: pa, q: 'why?' });
  });
  it('400 for a wrong paper, bad page, or a lesson without a paper', async () => {
    const { l } = setup();
    for (const bad of [{ ...pa, paperId: 'other' }, { ...pa, page: 0 }, { ...pa, page: 4 }, { ...pa, page: 1.5 }, { ...pa, page: '2' }, { ...pa, exact: '' }]) {
      expect((await postSide(req({ anchor: bad, question: 'q' }), ctx(l.id))).status).toBe(400);
    }
    const n = setup(false);
    expect((await postSide(req({ anchor: pa, question: 'q' }), ctx(n.l.id))).status).toBe(400);
  });
  it('applies the existing limits', async () => {
    const { l } = setup();
    for (const bad of [{ ...pa, exact: 'x'.repeat(5000) }, { ...pa, prefix: 'x'.repeat(5000) }, { ...pa, suffix: 'x'.repeat(5000) }]) {
      expect((await postSide(req({ anchor: bad, question: 'q' }), ctx(l.id))).status).toBe(400);
    }
  });
});
