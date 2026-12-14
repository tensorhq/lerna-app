import { describe, it, expect, afterEach } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import { GET as listBooks, POST as createBook } from '@/app/api/books/route';
import { PATCH as renameBook, DELETE as deleteBook } from '@/app/api/books/[bid]/route';
import { PUT as reorder } from '@/app/api/books/[bid]/order/route';
import { PUT as moveLesson } from '@/app/api/lessons/[id]/book/route';
import { POST as startLesson } from '@/app/api/lessons/route';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });

const req = (method: string, body?: unknown) => new Request('http://127.0.0.1:3000/x', {
  method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
});
const bctx = (bid: string) => ({ params: Promise.resolve({ bid }) });
const lctx = (id: string) => ({ params: Promise.resolve({ id }) });

function setup(): Repo {
  const repo = createRepo(openDb(':memory:'));
  g.__lerna = { repo };
  return repo;
}

describe('books API', () => {
  it('GET lists books (Journal last) and the default book', async () => {
    const repo = setup();
    const bk = repo.createBook('Rust');
    repo.setSetting('last_book', bk.id);
    const body = await (await listBooks()).json();
    expect(body.books.map((b: any) => b.title)).toEqual(['Rust', 'Journal']);
    expect(body.lastBookId).toBe(bk.id);
  });

  it('POST creates a book; empty or too-long titles are 400', async () => {
    const repo = setup();
    const res = await createBook(req('POST', { title: '  Deep Learning ' }));
    expect(res.status).toBe(201);
    const b = await res.json();
    expect(b.title).toBe('Deep Learning');
    expect(repo.getBook(b.id)).not.toBeNull();
    expect((await createBook(req('POST', { title: '  ' }))).status).toBe(400);
    expect((await createBook(req('POST', { title: 'x'.repeat(121) }))).status).toBe(400);
  });

  it('PATCH renames (Journal too); unknown is 404', async () => {
    const repo = setup();
    const j = repo.journal();
    const res = await renameBook(req('PATCH', { title: 'Scratch' }), bctx(j.id));
    expect(res.status).toBe(200);
    expect(repo.journal().title).toBe('Scratch');
    expect((await renameBook(req('PATCH', { title: 'x' }), bctx('nope'))).status).toBe(404);
    expect((await renameBook(req('PATCH', { title: '' }), bctx(j.id))).status).toBe(400);
  });

  it('DELETE moves lessons to Journal; deleting Journal is 400; unknown is 404', async () => {
    const repo = setup();
    const bk = repo.createBook('Rust');
    const l = repo.createLesson('R', bk.id);
    expect((await deleteBook(req('DELETE'), bctx(bk.id))).status).toBe(200);
    expect(repo.getLesson(l.id)!.bookId).toBe(repo.journal().id);
    expect((await deleteBook(req('DELETE'), bctx(repo.journal().id))).status).toBe(400);
    expect((await deleteBook(req('DELETE'), bctx('nope'))).status).toBe(404);
  });

  it('PUT order reorders; a wrong id set is 400', async () => {
    const repo = setup();
    const bk = repo.createBook('Rust');
    const a = repo.createLesson('A', bk.id);
    const b = repo.createLesson('B', bk.id);
    const x = repo.createLesson('X');
    expect((await reorder(req('PUT', { lessonIds: [b.id, a.id] }), bctx(bk.id))).status).toBe(200);
    expect(repo.listBookLessons(bk.id).map((l) => l.id)).toEqual([b.id, a.id]);
    expect((await reorder(req('PUT', { lessonIds: [a.id, x.id] }), bctx(bk.id))).status).toBe(400);
    expect((await reorder(req('PUT', { lessonIds: [a.id] }), bctx(bk.id))).status).toBe(400);
    expect((await reorder(req('PUT', { lessonIds: 'nope' }), bctx(bk.id))).status).toBe(400);
    expect((await reorder(req('PUT', { lessonIds: [] }), bctx('nope'))).status).toBe(404);
  });

  it('PUT /lessons/[id]/book moves a lesson; unknown lesson or book is 404', async () => {
    const repo = setup();
    const bk = repo.createBook('Rust');
    const l = repo.createLesson('L');
    const res = await moveLesson(req('PUT', { bookId: bk.id }), lctx(l.id));
    expect(res.status).toBe(200);
    expect((await res.json()).bookId).toBe(bk.id);
    expect((await moveLesson(req('PUT', { bookId: 'nope' }), lctx(l.id))).status).toBe(404);
    expect((await moveLesson(req('PUT', { bookId: bk.id }), lctx('nope'))).status).toBe(404);
    expect((await moveLesson(req('PUT', {}), lctx(l.id))).status).toBe(400);
  });

  it('POST /api/lessons with an unknown bookId is 400 before any run', async () => {
    const repo = setup();
    let started = false;
    g.__lerna = { repo, lessons: { startLesson: () => { started = true; throw new Error('should not start'); } } };
    const res = await startLesson(req('POST', { topic: 'Rust', bookId: 'nope' }));
    expect(res.status).toBe(400);
    expect(started).toBe(false);
    expect((await startLesson(req('POST', { topic: 'Rust', bookId: 5 }))).status).toBe(400);
  });

  it('POST /api/lessons passes a valid bookId to startLesson', async () => {
    const repo = setup();
    const bk = repo.createBook('Rust');
    const got: unknown[] = [];
    g.__lerna = { repo, lessons: { startLesson: (t: string, b?: string) => {
      got.push(t, b);
      return { lesson: { id: 'L' }, events: (async function* () { /* nothing */ })() };
    } } };
    const res = await startLesson(req('POST', { topic: 'Rust', bookId: bk.id }));
    expect(res.status).toBe(200);
    await res.text();
    expect(got).toEqual(['Rust', bk.id]);
  });
});
