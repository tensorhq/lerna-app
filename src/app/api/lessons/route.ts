import { getServer } from '@/lib/server';
import { toSSE } from '@/lib/sse';
import { LIMITS, tooLong } from '@/lib/limits';
import { claudeConfig } from '@/lib/health';
import { FolderError, checkFolders, parseFolders } from '@/lib/folders';
import { NotFoundError } from '@/lib/lesson/service';
import type { Folder } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json(getServer().repo.listLessons());
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const topic = typeof body?.topic === 'string' ? body.topic.trim() : '';
  const paperId = typeof body?.paperId === 'string' ? body.paperId.trim() : '';
  if (!topic === !paperId) return Response.json({ error: 'topic or paperId required' }, { status: 400 });
  if (topic.length > LIMITS.topic) return tooLong('topic', LIMITS.topic);
  const bookId = body?.bookId;
  if (bookId !== undefined && typeof bookId !== 'string') return Response.json({ error: 'invalid bookId' }, { status: 400 });
  const input = body?.folders === undefined ? [] : parseFolders(body.folders);
  if (!input) return Response.json({ error: 'invalid folders', field: 'folders' }, { status: 400 });
  const server = getServer();
  if (bookId !== undefined && !server.repo.getBook(bookId)) return Response.json({ error: 'book not found' }, { status: 400 });
  if (paperId && !server.repo.getPaper(paperId)) return Response.json({ error: 'paper not found' }, { status: 400 });
  let folders: Folder[] = [];
  try {
    if (input.length) folders = await checkFolders(input, claudeConfig(server.repo.getSetting));
  } catch (err) {
    if (err instanceof FolderError) return Response.json({ error: err.message, field: 'folders' }, { status: 400 });
    throw err;
  }
  let started;
  try {
    started = paperId
      ? server.lessons.startPaperLesson(paperId, bookId, folders)
      : server.lessons.startLesson(topic, bookId, folders);
  } catch (err) {
    if (paperId && err instanceof NotFoundError && err.message === 'Paper not found') return Response.json({ error: 'paper not found' }, { status: 400 });
    throw err;
  }
  const { lesson, events } = started;
  return toSSE(events, { lessonId: lesson.id });
}
