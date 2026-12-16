import { getServer } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ rid: string }> }) {
  const { rid } = await ctx.params;
  let id: string;
  try { id = decodeURIComponent(rid); } catch { return Response.json({ error: 'not found' }, { status: 404 }); }
  const tree = getServer().repos.tree(id);
  if (!tree) return Response.json({ error: 'not found' }, { status: 404 });
  return Response.json(tree);
}
