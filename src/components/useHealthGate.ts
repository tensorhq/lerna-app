'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * Gates a page on /api/health (cached server-side): false until it answers ok, so the page shows
 * <HealthChecking/> and fires none of its own API calls. Anything else (Claude Code not ready, another
 * Lerna holds ~/.lerna, ~/.lerna not writable, the server unreachable) sends the page to /setup.
 */
export function useHealthGate(): boolean {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    fetch('/api/health', { cache: 'no-store' })
      .then((r) => r.json())
      .then((h: { ok?: boolean; locked?: boolean }) => {
        if (!live) return;
        if (h.ok && !h.locked) setReady(true);
        else router.replace('/setup');
      })
      .catch(() => { if (live) router.replace('/setup'); });
    return () => { live = false; };
  }, [router]);
  return ready;
}
