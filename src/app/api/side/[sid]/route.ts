import { getServer } from '@/lib/server';
import { NotFoundError } from '@/lib/lesson/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req: Request, ctx: { params: Promise<{ sid: string }> }) {
  const { sid } = await ctx.params;
  const body = await req.json().catch(() => null);
  const state = body?.state;
  if (state !== 'open' && state !== 'collapsed' && state !== 'closed')
    return Response.json({ error: 'bad state' }, { status: 400 });
  try {
    return Response.json(getServer().side.setState(sid, state));
  } catch (err) {
    if (err instanceof NotFoundError) return Response.json({ error: 'not found' }, { status: 404 });
    throw err;
  }
}
