import { getServer } from '@/lib/server';
import { checkConfig, claudeConfig, health, type ClaudeConfig } from '@/lib/health';
import { checkUv, machineForConfig } from '@/lib/run/machine';
import { validSshHost } from '@/lib/claude/transport';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Where Claude runs: `claude_transport` (local | ssh) and `ssh_host`. */
function current() {
  const { repo } = getServer();
  return { transport: repo.getSetting('claude_transport') === 'ssh' ? 'ssh' : 'local', host: repo.getSetting('ssh_host') ?? '' };
}

/** The body as a config, or an error to answer with. */
async function parse(req: Request): Promise<{ transport: 'local' | 'ssh'; host: string; config: ClaudeConfig } | { error: string }> {
  const body = await req.json().catch(() => null);
  const transport = body?.transport;
  if (transport !== 'local' && transport !== 'ssh') return { error: 'transport must be local or ssh' };
  const host = typeof body?.host === 'string' ? body.host.trim() : '';
  const { repo } = getServer();
  if (transport === 'local') return { transport, host, config: { transport, claudePath: repo.getSetting('claude_path') || null } };
  if (!validSshHost(host)) return { error: 'Enter the host as written in ~/.ssh/config, or as user@host or user@host:port' };
  return { transport, host, config: { transport, host, installId: repo.getSetting('install_id')! } };
}

export async function GET() {
  return Response.json(current());
}

/**
 * Saves the setting (the runner follows on its next call), then re-runs the checks for it. Code folders
 * are tagged with the machine they were checked on, so after a switch the other machine's folders are
 * not passed to Claude (repo.usableFolders) and show as unavailable until the list is saved again.
 */
export async function PUT(req: Request) {
  const p = await parse(req);
  if ('error' in p) return Response.json({ error: p.error }, { status: 400 });
  const { repo } = getServer();
  repo.setSetting('claude_transport', p.transport);
  if (p.transport === 'ssh') repo.setSetting('ssh_host', p.host);
  return Response.json({ settings: current(), health: await health(claudeConfig(repo.getSetting), true), uv: await checkUv(machineForConfig(claudeConfig(repo.getSetting))) });
}

/** "Test connection": the checks for a config without saving it. */
export async function POST(req: Request) {
  const p = await parse(req);
  if ('error' in p) return Response.json({ error: p.error }, { status: 400 });
  const [h, uv] = await Promise.all([checkConfig(p.config), checkUv(machineForConfig(p.config))]);
  return Response.json({ health: { ...h, locked: false }, uv });
}
