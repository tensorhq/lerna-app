import { getServer } from '@/lib/server';
import { toSSE } from '@/lib/sse';
import { CellNotFoundError } from '@/lib/run/service';
import { parseCellBody } from '@/lib/run/body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = parseCellBody(await req.json().catch(() => null), false);
  if (parsed instanceof Response) return parsed;
  const { repo, runs } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  try {
    return toSSE(runs.run(id, parsed.ref, parsed.code as string, req.signal));
  } catch (err) {
    if (err instanceof CellNotFoundError) return Response.json({ error: 'not found' }, { status: 404 });
    throw err;
  }
}
