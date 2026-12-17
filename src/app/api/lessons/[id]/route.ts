import { getServer } from '@/lib/server';
import type { SideTurn } from '@/lib/types';
import type { CellView } from '@/lib/run/types';
import { messageBlocks } from '@/lib/run/blocks';
import { blockHash } from '@/lib/run/hash';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const { repo, lessons } = getServer();
  const lesson = repo.getLesson(id);
  if (!lesson) return Response.json({ error: 'not found' }, { status: 404 });
  const sideQuestions = repo.listSideQuestions(id);
  const sideTurns: Record<string, SideTurn[]> = {};
  for (const q of sideQuestions) sideTurns[q.id] = repo.listSideTurns(q.id);
  const content = new Map<string, string>();
  for (const m of repo.listMessages(id)) if (m.role === 'teacher') content.set(`lesson:${m.id}`, m.content);
  for (const turns of Object.values(sideTurns)) for (const t of turns) if (t.role === 'assistant') content.set(`side:${t.id}`, t.content);
  const cells: CellView[] = repo.listCells(id).map((c) => {
    const text = content.get(`${c.kind}:${c.messageId}`);
    const block = text == null ? undefined : messageBlocks(text)[c.index];
    return { ...c, currentHash: block ? blockHash(block.code) : null };
  });
  return Response.json({ lesson, book: repo.getBook(lesson.bookId), paper: repo.lessonPaper(id), repo: repo.lessonRepo(id), busy: lessons.isBusy(id), folders: repo.folderStatus(id), files: repo.listLessonFiles(id), messages: repo.listMessages(id), sideQuestions, sideTurns, cells, view: repo.getView(id) });
}
