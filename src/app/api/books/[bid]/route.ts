import { getServer } from '@/lib/server';
import { LIMITS, tooLong } from '@/lib/limits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ bid: string }> };

/** Renames a book (Journal included). */
export async function PATCH(req: Request, ctx: Ctx) {
  const { bid } = await ctx.params;
  const body = await req.json().catch(() => null);
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title) return Response.json({ error: 'title required' }, { status: 400 });
  if (title.length > LIMITS.bookTitle) return tooLong('title', LIMITS.bookTitle);
  const book = getServer().repo.renameBook(bid, title);
  if (!book) return Response.json({ error: 'not found' }, { status: 404 });
  return Response.json(book);
}

/** Deletes a book; its chapters move to the end of Journal. Journal itself cannot be deleted. */
export async function DELETE(_req: Request, ctx: Ctx) {
  const { bid } = await ctx.params;
  try {
    if (!getServer().repo.deleteBook(bid)) return Response.json({ error: 'not found' }, { status: 404 });
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof RangeError) return Response.json({ error: err.message }, { status: 400 });
    throw err;
  }
}
