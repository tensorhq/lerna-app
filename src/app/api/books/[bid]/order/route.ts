import { getServer } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Sets the chapter order: `lessonIds` must be exactly the book's lessons. */
export async function PUT(req: Request, ctx: { params: Promise<{ bid: string }> }) {
  const { bid } = await ctx.params;
  const body = await req.json().catch(() => null);
  const ids = body?.lessonIds;
  if (!Array.isArray(ids) || !ids.every((x: unknown) => typeof x === 'string'))
    return Response.json({ error: 'lessonIds must be an array of ids' }, { status: 400 });
  const { repo } = getServer();
  if (!repo.getBook(bid)) return Response.json({ error: 'not found' }, { status: 404 });
  try {
    repo.reorderBook(bid, ids);
  } catch (err) {
    if (err instanceof RangeError) return Response.json({ error: err.message }, { status: 400 });
    throw err;
  }
  return Response.json({ lessons: repo.listBookLessons(bid) });
}
