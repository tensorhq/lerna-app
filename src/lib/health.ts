import { locateClaude } from '@/lib/claude/locate';
import { nodeExec, preflight, preflightSsh, type Preflight } from '@/lib/claude/preflight';
import { ALREADY_RUNNING, lockFileShown, serverLock, type Holder } from '@/lib/lock';
import { lernaHome } from '@/lib/paths';

/**
 * Where `claude` is and whether it works, cached in memory so page loads don't spawn anything:
 * the path is found once (and again on Retry or when the `claude_path` setting changes), the preflight
 * result is kept for 60 s, per Claude config (changing the transport or host re-checks at once).
 * On globalThis: shared by the route bundles and across dev HMR.
 */
/** `lockError`: ~/.lerna can't be written (EACCES, ENOSPC, read-only); `locked`: another server holds it. */
export type Health = Preflight & { locked: boolean; holder?: Holder; lockError?: string; lockFile?: string };

/** Where Claude runs, from the settings `claude_transport`, `claude_path`, `ssh_host` and `install_id`. */
export type ClaudeConfig =
  | { transport: 'local'; claudePath: string | null }
  | { transport: 'ssh'; host: string; installId: string };

export function claudeConfig(getSetting: (key: string) => string | null): ClaudeConfig {
  const host = getSetting('ssh_host');
  const installId = getSetting('install_id');
  if (getSetting('claude_transport') === 'ssh' && host && installId) return { transport: 'ssh', host, installId };
  return { transport: 'local', claudePath: getSetting('claude_path') || null };
}

const TTL_MS = 60_000;
type Cache = { setting: string | null; path: string | null; located: boolean; key?: string; pendingKey?: string; result: Preflight | null; at: number; pending: Promise<Preflight> | null };
const g = globalThis as unknown as { __lernaHealth?: Cache };
const cache = (g.__lernaHealth ??= { setting: null, path: null, located: false, result: null, at: 0, pending: null });

function locate(setting: string | null, force: boolean): string | null {
  const s = setting || null;
  if (force || !cache.located || cache.setting !== s) {
    cache.path = locateClaude(s);
    cache.setting = s;
    cache.located = true;
  }
  return cache.path;
}

/** The binary the local transport spawns: the located absolute path, else plain `claude` (PATH; fails as "not installed"). */
export function claudeBin(setting: string | null): string {
  return locate(setting, false) ?? 'claude';
}

/** The checks for one config, uncached (Settings' "Test connection" runs this for a config not yet saved). */
export function checkConfig(config: ClaudeConfig, fresh = true): Promise<Preflight> {
  if (config.transport === 'ssh') return preflightSsh(config.host, config.installId);
  return preflight(locate(config.claudePath, fresh), nodeExec);
}

/** `fresh` (the setup page's Retry) finds claude again and re-runs the checks. `null`: only the lock is checked. */
export async function health(config: ClaudeConfig | null, fresh = false): Promise<Health> {
  const lock = serverLock();
  if (!lock.ok && 'error' in lock) return { ok: false, path: null, version: null, loggedIn: null, fix: lock.error, locked: false, lockError: lock.error };
  if (!lock.ok) return { ok: false, path: null, version: null, loggedIn: null, fix: ALREADY_RUNNING, locked: true, holder: lock.holder, lockFile: lockFileShown(lernaHome()) };
  const cfg = config ?? { transport: 'local', claudePath: null };
  const key = JSON.stringify(cfg);
  const stale = !cache.result || cache.key !== key || Date.now() - cache.at > TTL_MS;
  if (fresh || stale) {
    // One check at a time per config; a newer config's check supersedes (its result is the one kept).
    if (!cache.pending || cache.pendingKey !== key) {
      const p: Promise<Preflight> = checkConfig(cfg, fresh).then(
        (result) => {
          if (cache.pending === p) { cache.result = result; cache.key = key; cache.at = Date.now(); cache.pending = null; }
          return result;
        },
        (e) => { if (cache.pending === p) cache.pending = null; throw e; },
      );
      cache.pending = p;
      cache.pendingKey = key;
    }
    return { ...(await cache.pending), locked: false };
  }
  return { ...cache.result!, locked: false };
}
