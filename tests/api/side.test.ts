import { describe, it, expect, afterEach } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeIndex } from '@/lib/repo/index';
import { POST as postSide } from '@/app/api/lessons/[id]/side/route';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body: unknown) =>
  new Request('http://127.0.0.1:3000/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const paper = { id: 'pp', arxivId: '1', version: 1, title: 'P', authors: [], published: '', abstract: '', url: '', hasSource: false, pages: 3, fetchedAt: 1 , origin: 'arxiv' as const, fileName: null};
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

describe('POST side with a code anchor', () => {
  const gh = { id: 'a__b@0123456789ab', machine: 'local', owner: 'a', name: 'b', ref: null, sha: '0123456789ab', subpath: '', dir: '/d',
    description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
  const ca = { kind: 'code', repoId: gh.id, path: 'src/x.ts', startLine: 2, endLine: 4, exact: 'let x', prefix: 'a', suffix: 'b' };
  let prev: string | undefined;
  let home = '';
  const csetup = () => {
    const s = setup(false);
    prev = process.env.LERNA_HOME;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-side-'));
    process.env.LERNA_HOME = home;
    writeIndex(gh.id, 'local', ['src/x.ts']);
    const repo = (g.__lerna as { repo: ReturnType<typeof createRepo> }).repo;
    repo.putRepo(gh);
    repo.setLessonRepo(s.l.id, gh);
    return s;
  };
  afterEach(() => {
    if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
    if (home) fs.rmSync(home, { recursive: true, force: true });
  });
  it('accepts a valid anchor', async () => {
    const { l, asked } = csetup();
    const res = await postSide(req({ anchor: ca, question: 'why?' }), ctx(l.id));
    expect(res.status).toBe(200);
    expect(asked[0]).toMatchObject({ anchor: ca, q: 'why?' });
  });
  it('400 for a wrong repo, unknown path, bad lines, or a lesson without a repo', async () => {
    const { l } = csetup();
    for (const bad of [{ ...ca, repoId: 'other' }, { ...ca, path: 'nope.ts' }, { ...ca, startLine: 5 }, { ...ca, startLine: 0 }, { ...ca, endLine: 2.5 }]) {
      const res = await postSide(req({ anchor: bad, question: 'q' }), ctx(l.id));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('invalid code anchor');
    }
    const n = setup(false);
    expect((await postSide(req({ anchor: ca, question: 'q' }), ctx(n.l.id))).status).toBe(400);
  });
});
