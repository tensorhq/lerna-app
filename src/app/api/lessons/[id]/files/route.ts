import { getServer } from '@/lib/server';
import { BusyError } from '@/lib/lesson/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_ITEMS = 20;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `uploads` (name + base64 data) and `paths` (strings), each optional and at most 20; null when malformed. */
function parseBody(body: unknown): { uploads: { name: string; data: string }[]; paths: string[] } | null {
  if (!isObj(body)) return null;
  const { uploads = [], paths = [] } = body;
  if (!Array.isArray(uploads) || !Array.isArray(paths)) return null;
  if (uploads.length > MAX_ITEMS || paths.length > MAX_ITEMS) return null;
  if (!uploads.every((u) => isObj(u) && typeof u.name === 'string' && typeof u.data === 'string')) return null;
  if (!paths.every((p) => typeof p === 'string')) return null;
  return {
    uploads: (uploads as { name: string; data: string }[]).map((u) => ({ name: u.name, data: u.data })),
    paths: paths as string[],
  };
}

/** Adds files to the lesson: uploads, and paths the reader allowed. Answers with what was added and what failed. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const input = parseBody(await req.json().catch(() => null));
  if (!input) return Response.json({ error: 'invalid body' }, { status: 400 });
  const { repo, files } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  try {
    const uploaded = input.uploads.length ? await files.addUploads(id, input.uploads) : null;
    const allowed = input.paths.length ? await files.allow(id, input.paths) : null;
    const last = allowed ?? uploaded;
    if (!last) return Response.json({ files: repo.listLessonFiles(id), folders: repo.folderStatus(id), errors: [] });
    return Response.json({ ...last, errors: [...(uploaded?.errors ?? []), ...(allowed?.errors ?? [])] });
  } catch (err) {
    if (err instanceof BusyError) return Response.json({ error: 'Lerna is writing; add folders when the reply is done.' }, { status: 409 });
    throw err;
  }
}

/** Removes one lesson file by `?name=`. */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const name = new URL(req.url).searchParams.get('name');
  if (!name) return Response.json({ error: 'name required' }, { status: 400 });
  const { repo, files } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  if (!repo.listLessonFiles(id).some((f) => f.name === name)) return Response.json({ error: 'not found' }, { status: 404 });
  await files.remove(id, name);
  return Response.json({ files: repo.listLessonFiles(id) });
}
