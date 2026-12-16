import { getServer } from '@/lib/server';
import { lessonNotes, lessonPaperInfo, lessonRepoInfo } from '@/lib/notes/lessonNotes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The lesson's live notes: one section per outline step, plus each side question's text (for margin notes). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const { repo, notes } = getServer();
  const lesson = repo.getLesson(id);
  if (!lesson) return Response.json({ error: 'not found' }, { status: 404 });
  const { sections, questions } = lessonNotes(repo, notes, lesson);
  const paperInfo = lessonPaperInfo(repo, id);
  const repoInfo = paperInfo ? null : lessonRepoInfo(repo, id);
  const info = paperInfo ?? repoInfo;
  // A paper or repo lesson's end matter holds its glance: ask for it when stale (extrasStale needs notes).
  const stale = !!info && notes.extrasStale(id);
  if (stale) notes.requestExtras(id);
  const withState = info && { ...info, updating: stale || notes.extrasUpdating(id) };
  return Response.json({ sections, questions, paper: paperInfo ? withState : null, repo: repoInfo ? withState : null });
}
