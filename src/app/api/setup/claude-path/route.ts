import path from 'node:path';
import { getServer } from '@/lib/server';
import { claudeConfig, health } from '@/lib/health';
import { isExecutable } from '@/lib/claude/locate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Saves the `claude_path` setting (an empty path clears it), then re-runs the checks. */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const p = typeof body?.path === 'string' ? body.path.trim() : null;
  if (p === null || p.length > 1024) return Response.json({ error: 'path required' }, { status: 400 });
  if (p && !(path.isAbsolute(p) && isExecutable(p))) return Response.json({ error: 'That path is not an executable file' }, { status: 400 });
  const { repo } = getServer();
  repo.setSetting('claude_path', p);
  return Response.json(await health(claudeConfig(repo.getSetting), true));
}
