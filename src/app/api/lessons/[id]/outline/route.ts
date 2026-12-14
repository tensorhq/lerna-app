import { getServer } from '@/lib/server';
import { BusyError, NotFoundError } from '@/lib/lesson/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const outline = body?.outline;
  const valid = Array.isArray(outline) && outline.every((s: any) => s && typeof s.title === 'string' && typeof s.done === 'boolean'
    && (s.id === undefined || (typeof s.id === 'string' && s.id.length > 0)));
  if (!valid || !Number.isInteger(body?.currentStep)) return Response.json({ error: 'invalid body' }, { status: 400 });
  try {
    const server = getServer();
    const lesson = server.lessons.setOutline(
      id, outline.map((s: any) => ({ id: s.id, title: s.title, done: s.done })), body.currentStep);
    // A step marked done gets its final notes pass; steps edited away stop showing. Never fails the save.
    try { server.notes.request(id); } catch (err) { console.error('[outline] notes request failed', id, err); }
    return Response.json(lesson);
  } catch (err) {
    if (err instanceof BusyError) return Response.json({ error: 'Lerna is writing; edit the plan when the reply is done.' }, { status: 409 });
    if (err instanceof NotFoundError) return Response.json({ error: 'not found' }, { status: 404 });
    if (err instanceof RangeError) return Response.json({ error: err.message }, { status: 400 });
    throw err;
  }
}
