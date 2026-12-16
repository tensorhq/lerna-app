import { getServer } from '@/lib/server';
import { toSSE } from '@/lib/sse';
import { LIMITS, tooLong } from '@/lib/limits';
import { claudeConfig } from '@/lib/health';
import { FolderError, checkFolders, parseFolders } from '@/lib/folders';
import { NotFoundError } from '@/lib/lesson/service';
import { machineOf } from '@/lib/db/db';
import type { Folder } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json(getServer().repo.listLessons());
}

const README_NAMES = ['README.md', 'README', 'README.rst', 'readme.md'];

/** The first README of the subpath (when there is one) or else of the repo root; null when none can be shown. */
async function readReadme(repos: ReturnType<typeof getServer>['repos'], id: string, subpath: string, files: string[]): Promise<string | null> {
  const dirs = subpath ? [subpath + '/', ''] : [''];
  for (const dir of dirs) {
    for (const name of README_NAMES) {
      if (!files.includes(dir + name)) continue;
      const r = await repos.readFile(id, dir + name).catch(() => null);
      if (r && 'text' in r) return r.text;
    }
  }
  return null;
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const topic = typeof body?.topic === 'string' ? body.topic.trim() : '';
  const paperId = typeof body?.paperId === 'string' ? body.paperId.trim() : '';
  const repoId = typeof body?.repoId === 'string' ? body.repoId.trim() : '';
  if ([topic, paperId, repoId].filter(Boolean).length !== 1) return Response.json({ error: 'topic, paperId or repoId required' }, { status: 400 });
  if (topic.length > LIMITS.topic) return tooLong('topic', LIMITS.topic);
  const bookId = body?.bookId;
  if (bookId !== undefined && typeof bookId !== 'string') return Response.json({ error: 'invalid bookId' }, { status: 400 });
  const input = body?.folders === undefined ? [] : parseFolders(body.folders);
  if (!input) return Response.json({ error: 'invalid folders', field: 'folders' }, { status: 400 });
  const server = getServer();
  if (bookId !== undefined && !server.repo.getBook(bookId)) return Response.json({ error: 'book not found' }, { status: 400 });
  if (paperId && !server.repo.getPaper(paperId)) return Response.json({ error: 'paper not found' }, { status: 400 });
  const stored = repoId ? server.repo.getRepo(repoId, machineOf(server.repo.getSetting)) : null;
  if (repoId && !stored) return Response.json({ error: 'repo not found' }, { status: 400 });
  // The stored row keeps the first-ever subpath and ref; this lesson's own come from the request.
  const subpath = body?.subpath === undefined ? stored?.subpath ?? '' : body.subpath;
  const ref = body?.ref === undefined ? stored?.ref ?? null : body.ref;
  if (repoId && (typeof subpath !== 'string' || (ref !== null && (typeof ref !== 'string' || ref.length > 256 || /[\0\r\n]/.test(ref))))) return Response.json({ error: 'invalid subpath or ref' }, { status: 400 });
  const ghRepo = stored ? { ...stored, subpath: subpath as string, ref: ref as string | null } : null;
  let folders: Folder[] = [];
  try {
    if (input.length) folders = await checkFolders(input, claudeConfig(server.repo.getSetting));
  } catch (err) {
    if (err instanceof FolderError) return Response.json({ error: err.message, field: 'folders' }, { status: 400 });
    throw err;
  }
  let repoContext: { files: string[]; readme: string | null } | null = null;
  if (ghRepo) {
    const files = server.repos.tree(ghRepo.id)?.files;
    if (!files) return Response.json({ error: 'repo not found' }, { status: 400 });
    if (ghRepo.subpath && !files.some((f) => f.startsWith(`${ghRepo.subpath}/`))) return Response.json({ error: 'invalid subpath or ref' }, { status: 400 });
    repoContext = { files, readme: await readReadme(server.repos, ghRepo.id, ghRepo.subpath, files) };
  }
  let started;
  try {
    started = ghRepo && repoContext
      ? server.lessons.startRepoLesson(ghRepo, repoContext, bookId, folders)
      : paperId
      ? server.lessons.startPaperLesson(paperId, bookId, folders)
      : server.lessons.startLesson(topic, bookId, folders);
  } catch (err) {
    if (paperId && err instanceof NotFoundError && err.message === 'Paper not found') return Response.json({ error: 'paper not found' }, { status: 400 });
    throw err;
  }
  const { lesson, events } = started;
  return toSSE(events, { lessonId: lesson.id });
}
