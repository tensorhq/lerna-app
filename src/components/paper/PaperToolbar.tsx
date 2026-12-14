'use client';

import type { RefObject } from 'react';
import type { PaperStatus, PaperViewHandle } from '@/components/paper/PaperView';

/** The bar above the PDF: the page at the top of the view with previous/next, and zoom. Nothing floats over the paper. */
export function PaperToolbar({ status, view }: { status: PaperStatus | null; view: RefObject<PaperViewHandle | null> }) {
  const page = status?.page ?? 1;
  const pages = status?.pages ?? 0;
  return (
    <div className="paper-toolbar" role="toolbar" aria-label="Paper">
      <div className="paper-tb-group">
        <button type="button" className="paper-tb-btn" aria-label="Previous page" disabled={!pages || page <= 1}
          onClick={() => view.current?.goToPage(page - 1)}>‹</button>
        <span className="paper-tb-page" aria-live="polite">{pages ? `p. ${page} / ${pages}` : '…'}</span>
        <button type="button" className="paper-tb-btn" aria-label="Next page" disabled={!pages || page >= pages}
          onClick={() => view.current?.goToPage(page + 1)}>›</button>
      </div>
      <div className="paper-tb-group" role="group" aria-label="Zoom">
        <button type="button" className="paper-tb-btn" aria-label="Zoom out" disabled={!pages} onClick={() => view.current?.zoom(-1)}>−</button>
        <button type="button" className={`paper-tb-btn${status?.fit ? ' is-on' : ''}`} aria-label="Fit to width" aria-pressed={!!status?.fit}
          disabled={!pages} onClick={() => view.current?.zoom(null)}>Fit</button>
        <button type="button" className="paper-tb-btn" aria-label="Zoom in" disabled={!pages} onClick={() => view.current?.zoom(1)}>+</button>
      </div>
    </div>
  );
}
