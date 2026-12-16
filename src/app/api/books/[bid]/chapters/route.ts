import { getServer } from '@/lib/server';
import { lessonNotes, lessonPaperInfo, lessonRepoInfo } from '@/lib/notes/lessonNotes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The book and its chapters in order, each rendered from its lesson's notes, with its end matter.
 * Stale end matter of a lesson that has notes is requested here (a book page opening or polling).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ bid: string }> }) {
  const { bid } = await ctx.params;
  const { repo, notes } = getServer();
  const book = repo.getBook(bid);
  if (!book) return Response.json({ error: 'not found' }, { status: 404 });
  const chapters = repo.listBookLessons(bid).map((lesson) => {
    const { sections, questions, numbers } = lessonNotes(repo, notes, lesson);
    const extrasStale = notes.extrasStale(lesson.id);
    if (extrasStale && sections.some((s) => s.body !== null)) notes.requestExtras(lesson.id);
    const e = repo.getExtras(lesson.id);
    return {
      lessonId: lesson.id,
      title: lesson.title,
      sections,
      questions,
      numbers,
      extras: e ? { keyIdeas: e.keyIdeas, review: e.review, updatedAt: e.updatedAt } : null,
      extrasStale,
      paper: lessonPaperInfo(repo, lesson.id),
      repo: lessonRepoInfo(repo, lesson.id),
      extrasUpdating: notes.extrasUpdating(lesson.id),
    };
  });
  return Response.json({ book, chapters });
}
