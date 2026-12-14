import { getServer } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const { repo, envs } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  const env = envs.info(id);
  return Response.json({ env: env && { ...env, preparing: envs.preparing(id) } });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const { repo, envs, runs } = getServer();
  if (!repo.getLesson(id)) return Response.json({ error: 'not found' }, { status: 404 });
  if (runs.isBusy(id) || envs.preparing(id).length) return Response.json({ error: 'busy' }, { status: 409 });
  // Close the lesson's Python session first: it still has the old packages loaded, and the next run must
  // start a new one (and a fresh prelude) in the rebuilt environment.
  runs.restart(id);
  await envs.reset(id);
  return Response.json({ ok: true });
}
