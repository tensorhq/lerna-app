import { getServer } from '@/lib/server';
import { toSSE } from '@/lib/sse';
import { LIMITS, tooLong } from '@/lib/limits';
import { BusyError, NotFoundError } from '@/lib/lesson/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request, ctx: { params: Promise<{ sid: string }> }) {
  const { sid } = await ctx.params;
  const body = await req.json().catch(() => null);
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text) return Response.json({ error: 'text required' }, { status: 400 });
  if (text.length > LIMITS.text) return tooLong('text', LIMITS.text);
  try {
    return toSSE(getServer().side.followUp(sid, text));
  } catch (err) {
    if (err instanceof BusyError) return Response.json({ error: 'busy' }, { status: 409 });
    if (err instanceof NotFoundError) return Response.json({ error: 'not found' }, { status: 404 });
    throw err;
  }
}
