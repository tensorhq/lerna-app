import { getServer } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_ID = 100;
const MAX_PATH = 1024;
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
  let repoPath: string | null | undefined;
  if (b.repoPath !== undefined) {
    if (b.repoPath !== null && !(typeof b.repoPath === 'string' && b.repoPath.length > 0 && b.repoPath.length <= MAX_PATH)) return bad(`repoPath must be a string of 1 to ${MAX_PATH} characters or null`);
    repoPath = b.repoPath as string | null;
  }
  let repoLine: number | null | undefined;
  if (b.repoLine !== undefined) {
    if (b.repoLine !== null && !(typeof b.repoLine === 'number' && Number.isInteger(b.repoLine) && b.repoLine > 0)) return bad('repoLine must be a positive integer or null');
    repoLine = b.repoLine as number | null;
  }
  const { repo } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  repo.putView(id, { messageId: b.messageId, offset: Math.min(1, Math.max(0, b.offset)), mode: b.mode, seenMessageId: b.seenMessageId, paperPage, paperOffset, repoPath, repoLine });
  return Response.json({ ok: true });
}
