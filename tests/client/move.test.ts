import { describe, it, expect } from 'vitest';
import { moveLessonToBook, moveTarget, withMovedLesson } from '@/lib/client/move';
import type { Book, Lesson } from '@/lib/types';

const book = (id: string, title: string): Book => ({ id, title, position: 0, createdAt: 0, isJournal: false });
const lesson: Lesson = { id: 'L', title: 'T', outline: [{ id: 'a', title: 'A', done: false }], currentStep: 0,
  claudeSessionId: null, createdAt: 0, updatedAt: 0, bookId: 'j', positionInBook: 3 };

describe('withMovedLesson', () => {
  it('swaps in the new book and the moved lesson\'s place, keeping the rest of the data', () => {
    const d = { lesson, book: book('j', 'Journal'), busy: true, extra: 1 };
    const moved = { ...lesson, bookId: 'r', positionInBook: 0, outline: [] };
    const next = withMovedLesson(d, moved, book('r', 'Rust'));
    expect(next.book).toEqual(book('r', 'Rust'));
    expect(next.lesson.bookId).toBe('r');
    expect(next.lesson.positionInBook).toBe(0);
    // Only the book fields come from the move response: a concurrent outline change is not undone.
    expect(next.lesson.outline).toEqual(lesson.outline);
    expect(next.busy).toBe(true);
    expect(next.extra).toBe(1);
  });
});

describe('moveLessonToBook', () => {
  it('PUTs JSON and returns the moved lesson', async () => {
    const seen: [string, RequestInit | undefined][] = [];
    const f = (async (url: string, init?: RequestInit) => {
      seen.push([url, init]);
      return Response.json({ ...lesson, bookId: 'r' });
    }) as typeof fetch;
    const l = await moveLessonToBook('L', 'r', f);
    expect(l.bookId).toBe('r');
    expect(seen[0][0]).toBe('/api/lessons/L/book');
    expect(seen[0][1]?.method).toBe('PUT');
    expect((seen[0][1]?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(seen[0][1]?.body))).toEqual({ bookId: 'r' });
  });

  it('throws the server\'s error message on failure', async () => {
    const f = (async () => Response.json({ error: 'not found' }, { status: 404 })) as unknown as typeof fetch;
    await expect(moveLessonToBook('L', 'nope', f)).rejects.toThrow('not found');
  });
});

describe('moveTarget', () => {
  const j = book('j', 'Journal');
  const r = book('r', 'Rust');
  it('a book just created (not yet in the list) is still a target', () => {
    expect(moveTarget('n', 'j', [j, r], book('n', 'New'))).toEqual({ move: book('n', 'New') });
  });
  it('a listed book is a target; the current book is no move', () => {
    expect(moveTarget('r', 'j', [j, r])).toEqual({ move: r });
    expect(moveTarget('j', 'j', [j, r])).toEqual({ stay: true });
  });
  it('an unknown id is an error, never a silent no-op', () => {
    expect(moveTarget('x', 'j', [j, r])).toEqual({ error: expect.stringMatching(/not found/i) });
  });
});

describe('moveLessonToBook with a bad body', () => {
  it('treats a 200 without a lesson as an error', async () => {
    const f = (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch;
    await expect(moveLessonToBook('L', 'r', f)).rejects.toThrow();
  });
});
