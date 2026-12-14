import { getServer } from '@/lib/server';
import { toSSE } from '@/lib/sse';
import { LIMITS, tooLong } from '@/lib/limits';
import { BusyError, NotFoundError, NothingToRetryError } from '@/lib/lesson/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  // { retry: true } resends the last student turn that got no reply (a failed start or turn).
  const retry = body?.retry === true;
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text && !retry) return Response.json({ error: 'text required' }, { status: 400 });
  if (text.length > LIMITS.text) return tooLong('text', LIMITS.text);
  try {
    return toSSE(getServer().lessons.sendTurn(id, text, { retry }));
  } catch (err) {
    if (err instanceof BusyError) return Response.json({ error: 'busy' }, { status: 409 });
    if (err instanceof NotFoundError) return Response.json({ error: 'not found' }, { status: 404 });
    if (err instanceof NothingToRetryError) return Response.json({ error: err.message }, { status: 400 });
    throw err;
  }
}
