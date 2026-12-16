import { describe, it, expect, afterEach } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { PUT as putView } from '@/app/api/lessons/[id]/view/route';
import { GET as getLesson } from '@/app/api/lessons/[id]/route';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body: unknown) =>
  new Request('http://127.0.0.1:3000/x', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const ok = { messageId: 'm1', offset: 0.4, mode: 'lesson', seenMessageId: null };

function setup() {
  const repo = createRepo(openDb(':memory:'));
  const l = repo.createLesson('T');
  g.__lerna = { repo, runs: { isBusy: () => false }, envs: {}, lessons: { isBusy: () => false } };
  return { repo, l };
}

describe('PUT view', () => {
  it('stores the view', async () => {
    const { repo, l } = setup();
    const res = await putView(req(ok), ctx(l.id));
    expect(await res.json()).toEqual({ ok: true });
    expect(repo.getView(l.id)).toMatchObject(ok);
  });
  it('404 for unknown lesson', async () => {
    setup();
    expect((await putView(req(ok), ctx('nope'))).status).toBe(404);
  });
  it('400 for bad mode / non-finite offset / long id', async () => {
    const { l } = setup();
    for (const bad of [
      { ...ok, mode: 'x' }, { ...ok, offset: 'a' }, { ...ok, offset: null }, { ...ok, offset: 1e999 },
      { ...ok, messageId: 'a'.repeat(101) }, { ...ok, seenMessageId: 5 }, { ...ok, messageId: undefined },
    ]) {
      expect((await putView(req(bad), ctx(l.id))).status).toBe(400);
    }
    expect((await putView(new Request('http://x', { method: 'PUT', body: 'nope' }), ctx(l.id))).status).toBe(400);
  });
  it('offset is clamped', async () => {
    const { repo, l } = setup();
    await putView(req({ ...ok, offset: 7 }), ctx(l.id));
    expect(repo.getView(l.id)!.offset).toBe(1);
    await putView(req({ ...ok, offset: -3 }), ctx(l.id));
    expect(repo.getView(l.id)!.offset).toBe(0);
  });
  it('GET lesson includes view', async () => {
    const { l } = setup();
    expect((await (await getLesson(new Request('http://x'), ctx(l.id))).json()).view).toBeNull();
    await putView(req(ok), ctx(l.id));
    const body = await (await getLesson(new Request('http://x'), ctx(l.id))).json();
    expect(body.view).toMatchObject(ok);
  });
});

describe('PUT view paper position', () => {
  it('stores paperPage and paperOffset', async () => {
    const { repo, l } = setup();
    expect((await putView(req({ ...ok, paperPage: 3, paperOffset: 0.5 }), ctx(l.id))).status).toBe(200);
    expect(repo.getView(l.id)).toMatchObject({ paperPage: 3, paperOffset: 0.5 });
  });
  it('a body without paper fields keeps the stored ones', async () => {
    const { repo, l } = setup();
    await putView(req({ ...ok, paperPage: 3, paperOffset: 0.5 }), ctx(l.id));
    await putView(req({ ...ok, offset: 0.9 }), ctx(l.id));
    expect(repo.getView(l.id)).toMatchObject({ offset: 0.9, paperPage: 3, paperOffset: 0.5 });
  });
  it('an old body still works', async () => {
    const { repo, l } = setup();
    expect((await putView(req(ok), ctx(l.id))).status).toBe(200);
    expect(repo.getView(l.id)).toMatchObject({ paperPage: null, paperOffset: 0 });
  });
  it('null clears the page; offset is clamped; bad values are 400', async () => {
    const { repo, l } = setup();
    await putView(req({ ...ok, paperPage: 3, paperOffset: 7 }), ctx(l.id));
    expect(repo.getView(l.id)).toMatchObject({ paperPage: 3, paperOffset: 1 });
    await putView(req({ ...ok, paperPage: null }), ctx(l.id));
    expect(repo.getView(l.id)).toMatchObject({ paperPage: null, paperOffset: 1 });
    for (const bad of [{ paperPage: 0 }, { paperPage: 1.5 }, { paperPage: 'a' }, { paperOffset: 'a' }, { paperOffset: 1e999 }]) {
      expect((await putView(req({ ...ok, ...bad }), ctx(l.id))).status).toBe(400);
    }
  });
});

describe('PUT view repo position', () => {
  it('stores repoPath and repoLine; a body without them keeps the stored ones', async () => {
    const { repo, l } = setup();
    expect((await putView(req({ ...ok, repoPath: 'src/a.ts', repoLine: 40 }), ctx(l.id))).status).toBe(200);
    expect(repo.getView(l.id)).toMatchObject({ repoPath: 'src/a.ts', repoLine: 40 });
    await putView(req({ ...ok, offset: 0.9 }), ctx(l.id));
    expect(repo.getView(l.id)).toMatchObject({ offset: 0.9, repoPath: 'src/a.ts', repoLine: 40 });
  });
  it('an old body reads back null; null clears; bad values are 400', async () => {
    const { repo, l } = setup();
    await putView(req(ok), ctx(l.id));
    expect(repo.getView(l.id)).toMatchObject({ repoPath: null, repoLine: null });
    await putView(req({ ...ok, repoPath: 'a', repoLine: 2 }), ctx(l.id));
    await putView(req({ ...ok, repoPath: null, repoLine: null }), ctx(l.id));
    expect(repo.getView(l.id)).toMatchObject({ repoPath: null, repoLine: null });
    for (const bad of [{ repoPath: 5 }, { repoPath: '' }, { repoPath: 'a'.repeat(1025) }, { repoLine: 0 }, { repoLine: 1.5 }, { repoLine: 'a' }]) {
      expect((await putView(req({ ...ok, ...bad }), ctx(l.id))).status).toBe(400);
    }
  });
});
