import { getServer } from '@/lib/server';
import { claudeConfig } from '@/lib/health';
import { FolderError, checkFolderList, parseFolders } from '@/lib/folders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BUSY = 'Lerna is writing; change the folders when the reply is done.';

/**
 * Sets the lesson's code folders: `{ folders: [{ path, writable }] }`. Each new path must be a folder where
 * Claude runs (checked here, or over SSH); it is stored as its real path. Folders already attached are
 * checked again, but one that fails (unavailable) is kept as it was rather than refusing the save. A change drops the lesson's and
 * its side questions' Claude sessions (the next turn rebuilds with the new tools). Refused while a turn
 * or a side answer is running.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const input = parseFolders(body?.folders);
  if (!input) return Response.json({ error: 'invalid body' }, { status: 400 });
  const { repo, lessons } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  const busy = () => lessons.isBusy(id) || repo.listSideQuestions(id).some((q) => q.status === 'answering');
  if (busy()) return Response.json({ error: BUSY }, { status: 409 });
  let checked;
  try {
    // Stored folders that fail the check now (unavailable) are kept as they are, so they can be removed.
    checked = await checkFolderList(input, new Set(repo.listFolders(id).map((f) => f.path)), claudeConfig(repo.getSetting));
  } catch (err) {
    if (err instanceof FolderError) return Response.json({ error: err.message }, { status: 400 });
    throw err;
  }
  // The check may have taken a while over SSH: a turn could have started meanwhile.
  if (busy()) return Response.json({ error: BUSY }, { status: 409 });
  repo.replaceFolders(id, checked.folders, checked.unchecked);
  return Response.json({ folders: repo.folderStatus(id) });
}
