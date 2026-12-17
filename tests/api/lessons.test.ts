import { describe, it, expect, afterEach } from 'vitest';
import { NotFoundError } from '@/lib/lesson/service';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { createFakeRunner } from '@/lib/claude/runner';
import { createLessonService } from '@/lib/lesson/service';
import { POST } from '@/app/api/lessons/route';
import { GET as getLesson } from '@/app/api/lessons/[id]/route';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });
const post = (body: unknown) => POST(new Request('http://127.0.0.1:3000/api/lessons', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
const paper = { id: '1706.03762v7', arxivId: '1706.03762', version: 7, title: 'T', authors: ['A'], published: '2017-06-12', abstract: 'a', url: 'u', hasSource: true, pages: 1, fetchedAt: 1 , origin: 'arxiv' as const, fileName: null};

function setup() {
  const repo = createRepo(openDb(':memory:'));
  repo.putPaper(paper);
  const started: unknown[][] = [];
  const reads: string[] = [];
  g.__lerna = { repo, repos: {
    tree: () => ({ files: ['README.md', 'docs/README.md', 'a.ts'] }),
    readFile: async (_id: string, p: string) => { reads.push(p); return p === 'README.md' ? { notShown: true } : { text: `# ${p}` }; },
  }, lessons: {
    isBusy: () => false,
    startLesson: (...a: unknown[]) => { started.push(['topic', ...a]); return { lesson: repo.createLesson('x'), events: (async function* () {})() }; },
    startRepoLesson: (...a: unknown[]) => { started.push(['repo', ...a]); return { lesson: repo.createLesson('r'), events: (async function* () {})() }; },
    startPaperLesson: (...a: unknown[]) => { started.push(['paper', ...a]); return { lesson: repo.createLesson('p'), events: (async function* () {})() }; },
  } };
  return { repo, started, reads };
}

describe('POST /api/lessons', () => {
  it('requires exactly one of topic and paperId', async () => {
    setup();
    for (const b of [{}, { topic: 'a', paperId: paper.id }, { topic: ' ' }, { paperId: '' }]) {
      const res = await post(b);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('topic, paperId or repoId required');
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
  it('rejects topic with repoId, and an unknown repo', async () => {
    setup();
    const both = await post({ topic: 'a', repoId: 'x' });
    expect(both.status).toBe(400);
    const res = await post({ repoId: 'nope' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('repo not found');
  });
  it('starts a repo lesson with the file list and README', async () => {
    const { repo, started, reads } = setup();
    const r = { id: 'a__b@0123456789ab', machine: 'local', owner: 'a', name: 'b', ref: null, sha: '0123456789ab', subpath: 'docs', dir: '/d',
      description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
    repo.putRepo(r);
    const res = await post({ repoId: r.id });
    expect(res.status).toBe(200);
    await res.text();
    expect(started[0][0]).toBe('repo');
    expect(started[0][1]).toMatchObject({ id: r.id });
    expect(started[0][2]).toEqual({ files: ['README.md', 'docs/README.md', 'a.ts'], readme: '# docs/README.md' });
    expect(reads).toEqual(['docs/README.md']);
  });
  it('each repo lesson keeps its own subpath and ref, whatever the stored row holds', async () => {
    const repo = createRepo(openDb(':memory:'));
    const r = { id: 'a__b@0123456789ab', machine: 'local', owner: 'a', name: 'b', ref: null, sha: '0123456789ab', subpath: '', dir: '/d',
      description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
    repo.putRepo(r);
    const runner = createFakeRunner(() => [{ type: 'session', sessionId: 's' }, { type: 'done', sessionId: 's', text: 'x' }]);
    g.__lerna = { repo, repos: {
      tree: () => ({ files: ['README.md', 'docs/a.md', 'src/x.ts'] }),
      readFile: async () => ({ notShown: true }),
    }, lessons: createLessonService({ repo, runner }) };
    const run = async (extra: object) => { const res = await post({ repoId: r.id, ...extra }); expect(res.status).toBe(200); await res.text(); };
    await run({ subpath: 'docs', ref: 'v1' });
    await run({ subpath: 'src', ref: null });
    const ls = repo.listLessons().sort((x, y) => x.createdAt - y.createdAt || x.title.localeCompare(y.title));
    expect(ls.map((l) => l.title).sort()).toEqual(['a/b/docs', 'a/b/src']);
    const byTitle = Object.fromEntries(ls.map((l) => [l.title, repo.lessonRepo(l.id)!]));
    expect(byTitle['a/b/docs']).toMatchObject({ subpath: 'docs', ref: 'v1' });
    expect(byTitle['a/b/src']).toMatchObject({ subpath: 'src', ref: null });
    expect(repo.getRepo(r.id, 'local')).toMatchObject({ subpath: '', ref: null });
  });
  it('rejects a subpath missing from the clone and a bad ref', async () => {
    const { repo } = setup();
    const r = { id: 'a__b@0123456789ab', machine: 'local', owner: 'a', name: 'b', ref: null, sha: '0123456789ab', subpath: '', dir: '/d',
      description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
    repo.putRepo(r);
    for (const extra of [{ subpath: 'nope' }, { subpath: 'a.ts' }, { subpath: 3 }, { ref: 'x'.repeat(257) }, { ref: 'a\nb' }, { ref: 'a\0b' }, { ref: 5 }]) {
      const res = await post({ repoId: r.id, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
  });
  it('GET lesson includes the repo', async () => {
    const { repo } = setup();
    const r = { id: 'a__b@0123456789ab', machine: 'local', owner: 'a', name: 'b', ref: null, sha: '0123456789ab', subpath: '', dir: '/d',
      description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
    repo.putRepo(r);
    const l = repo.createLesson('r');
    repo.setLessonRepo(l.id, r);
    const body = await (await getLesson(new Request('http://x'), { params: Promise.resolve({ id: l.id }) })).json();
    expect(body.repo.id).toBe(r.id);
  });
});
