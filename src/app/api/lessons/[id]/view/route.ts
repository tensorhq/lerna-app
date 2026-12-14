import { getServer } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_ID = 100;
const bad = (error: string) => Response.json({ error }, { status: 400 });
const idOrNull = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length <= MAX_ID);

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b || typeof b !== 'object') return bad('invalid body');
  if (typeof b.offset !== 'number' || !Number.isFinite(b.offset)) return bad('offset must be a finite number');
  if (b.mode !== 'lesson' && b.mode !== 'notes') return bad('mode must be lesson or notes');
  if (!idOrNull(b.messageId) || !idOrNull(b.seenMessageId)) return bad(`ids must be strings of at most ${MAX_ID} characters or null`);
  let paperPage: number | null | undefined;
  if (b.paperPage !== undefined) {
    if (b.paperPage !== null && !(typeof b.paperPage === 'number' && Number.isInteger(b.paperPage) && b.paperPage > 0)) return bad('paperPage must be a positive integer or null');
    paperPage = b.paperPage as number | null;
  }
  let paperOffset: number | undefined;
  if (b.paperOffset !== undefined) {
    if (typeof b.paperOffset !== 'number' || !Number.isFinite(b.paperOffset)) return bad('paperOffset must be a finite number');
    paperOffset = Math.min(1, Math.max(0, b.paperOffset));
  }
  const { repo } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  repo.putView(id, { messageId: b.messageId, offset: Math.min(1, Math.max(0, b.offset)), mode: b.mode, seenMessageId: b.seenMessageId, paperPage, paperOffset });
  return Response.json({ ok: true });
}
