import { getServer } from '@/lib/server';
import { readPaperText } from '@/lib/paper/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PID = /^(?:[A-Za-z0-9._-]+v\d+|file-[0-9a-f]{12})$/;

export async function GET(_req: Request, ctx: { params: Promise<{ pid: string }> }) {
  const { pid } = await ctx.params;
  if (!PID.test(pid)) return Response.json({ error: 'not found' }, { status: 404 });
  const paper = getServer().repo.getPaper(pid);
  const text = paper ? readPaperText(pid) : null;
  if (!paper || !text) return Response.json({ error: 'not found' }, { status: 404 });
  return Response.json({ paper, pages: text.pages });
}
