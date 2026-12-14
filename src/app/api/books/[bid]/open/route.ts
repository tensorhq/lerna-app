import { getServer } from '@/lib/server';
import { openBookFile } from '@/lib/export/exportBook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Body `{ what: 'pdf' | 'folder' | 'tex' }`: opens the exported PDF, or reveals it (or the .tex) in Finder. */
export async function POST(req: Request, ctx: { params: Promise<{ bid: string }> }) {
  const { bid } = await ctx.params;
  const body = await req.json().catch(() => null);
  const r = await openBookFile({ repo: getServer().repo, bid, what: body?.what });
  return Response.json(r.body, { status: r.status });
}
