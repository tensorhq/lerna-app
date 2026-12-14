import type { StreamError } from '@/lib/client/sse';

/** Banner copy for ClaudeError kinds (verbatim from the brief). */
export function errorCopy(e: Pick<StreamError, 'error'>): string {
  switch (e.error) {
    case 'not_installed': return "Claude Code isn't installed";
    case 'logged_out': return 'Claude Code is logged out — run `claude` and log in';
    case 'rate_limited': return 'Rate limited — try again later';
    default: return 'Something went wrong';
  }
}
