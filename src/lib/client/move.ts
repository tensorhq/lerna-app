import type { Book, Lesson } from '@/lib/types';

/** Moves a lesson to the end of another book; returns the moved lesson or throws with the server's message. */
export async function moveLessonToBook(lessonId: string, bookId: string, f: typeof fetch = fetch): Promise<Lesson> {
  const res = await f(`/api/lessons/${lessonId}/book`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookId }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? (res.statusText || `move failed (${res.status})`));
  if (!body || typeof body.id !== 'string' || typeof body.bookId !== 'string') throw new Error('unexpected response from the server');
  return body as Lesson;
}

/** Lesson data after a move: the new book, and only the book fields of the moved lesson (nothing else is undone). */
export function withMovedLesson<D extends { lesson: Lesson; book: Book | null }>(d: D, moved: Lesson, book: Book): D {
  return { ...d, lesson: { ...d.lesson, bookId: moved.bookId, positionInBook: moved.positionInBook }, book };
}

/**
 * What choosing `bookId` in the move menu means. `created` is a book made from "New book…" in that
 * same pick: it may not be in `books` yet (the list updates on the next render).
 */
export function moveTarget(bookId: string, currentId: string | undefined, books: Book[], created?: Book):
  { move: Book } | { stay: true } | { error: string } {
  if (bookId === currentId) return { stay: true };
  const target = created?.id === bookId ? created : books.find((b) => b.id === bookId);
  return target ? { move: target } : { error: 'Book not found; reopen Move and try again.' };
}
