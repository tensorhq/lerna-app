import { getServer } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Moves the lesson to the end of another book. */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (typeof body?.bookId !== 'string') return Response.json({ error: 'bookId required' }, { status: 400 });
  const lesson = getServer().repo.moveLesson(id, body.bookId);
  if (!lesson) return Response.json({ error: 'not found' }, { status: 404 });
  return Response.json(lesson);
}
