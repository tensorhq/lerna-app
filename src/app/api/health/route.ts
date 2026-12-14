import { getServer } from '@/lib/server';
import { claudeConfig, health } from '@/lib/health';
import { serverLock } from '@/lib/lock';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Preflight (cached 60 s; `?fresh=1` re-runs it) plus whether another Lerna server holds ~/.lerna. Not lock-guarded. */
export async function GET(req: Request) {
  const fresh = new URL(req.url).searchParams.get('fresh') === '1';
  const config = serverLock().ok ? claudeConfig(getServer().repo.getSetting) : null;
  return Response.json(await health(config, fresh));
}
