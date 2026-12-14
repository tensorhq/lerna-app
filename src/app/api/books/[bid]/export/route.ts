import { getServer } from '@/lib/server';
import { exportBook, exportPhase } from '@/lib/export/exportBook';
import { findTectonic } from '@/lib/export/tectonic';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Exports the book to PDF with Tectonic. Body `{ anyway?: boolean }`: with `anyway`, sections that
 * fail have their math set as text and the compile is retried (up to 5 times).
 */
export async function POST(req: Request, ctx: { params: Promise<{ bid: string }> }) {
  const { bid } = await ctx.params;
  const body = await req.json().catch(() => null);
  const { repo, notes } = getServer();
  const linkBase = process.env.LERNA_DESKTOP === '1' ? 'lerna://' : `http://${req.headers.get('host') ?? '127.0.0.1:3000'}`;
  const r = await exportBook({ repo, notes, bid, linkBase, anyway: body?.anyway === true, tectonic: findTectonic() });
  if (!r) return Response.json({ error: 'not found' }, { status: 404 });
  if (!r.ok && 'busy' in r) return Response.json(r, { status: 409 });
  return Response.json(r);
}

/** The book's running export: `{ phase: 'end-matter' | 'compiling' | null }` (null when none is running). */
export async function GET(_req: Request, ctx: { params: Promise<{ bid: string }> }) {
  const { bid } = await ctx.params;
  return Response.json({ phase: exportPhase(bid) });
}
