import { getServer } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Paths in `{ text }` that Lerna can't read yet and the reader should be asked about. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (typeof body?.text !== 'string') return Response.json({ error: 'invalid body' }, { status: 400 });
  const { repo, files } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  return Response.json({ ask: await files.needsAsking(id, body.text) });
}
