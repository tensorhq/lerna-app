'use client';

import { errorCopy } from '@/lib/client/errors';
import type { StreamError } from '@/lib/client/sse';

export function ErrorBanner({ error, onDismiss }: { error: StreamError | null; onDismiss: () => void }) {
  if (!error) return null;
  return (
    <div className="banner" role="alert">
      <span>{errorCopy(error)}</span>
      {error.message && <span className="banner-detail" title={error.message}>{error.message.slice(0, 140)}</span>}
      <button type="button" onClick={onDismiss} aria-label="Dismiss">×</button>
    </div>
  );
}
