import { getServer } from '@/lib/server';
import { RepoError } from '@/lib/repo/meta';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: { params: Promise<{ rid: string }> }) {
  const { rid } = await ctx.params;
  let id: string;
  try { id = decodeURIComponent(rid); } catch { return Response.json({ error: 'not found' }, { status: 404 }); }
  const repos = getServer().repos;
  if (!repos.tree(id)) return Response.json({ error: 'not found' }, { status: 404 });
  const path = new URL(req.url).searchParams.get('path');
  if (!path) return Response.json({ error: "That file isn't in this repo.", code: 'bad-ref' }, { status: 400 });
  try {
    return Response.json(await repos.readFile(id, path));
  } catch (err) {
    if (err instanceof RepoError) return Response.json({ error: err.message, code: err.code }, { status: 400 });
    console.error('[repos]', err);
    return Response.json({ error: "Couldn't read that file.", code: 'failed' }, { status: 502 });
  }
}
