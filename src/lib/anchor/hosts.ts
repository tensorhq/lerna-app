import { textQuote } from '@/lib/anchor/textQuote';
import { isMessageAnchor, isPaperAnchor, type Anchor } from '@/lib/types';

/**
 * Anchor hosts: the elements whose `plainText` anchors are offsets into. A finished teacher message
 * (`[data-teacher-message][data-message-id]`) or a PDF page's text layer
 * (`[data-paper-text][data-paper-id][data-page]`).
 */

/** The element under `surface` that `a` is anchored in, or null when it isn't rendered. */
export function hostFor(surface: HTMLElement, a: Anchor): HTMLElement | null {
  if (isPaperAnchor(a)) {
    return surface.querySelector<HTMLElement>(
      `[data-paper-text][data-paper-id="${CSS.escape(a.paperId)}"][data-page="${a.page}"]`,
    );
  }
  if (!isMessageAnchor(a)) return null;
  return surface.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(a.messageId)}"]`);
}

export type AnchorHost = { el: HTMLElement; anchor(plain: string, start: number, end: number): Anchor };

/** The anchor host containing `node`, if any. A streaming message (no id yet) is not a host. */
export function anchorHost(node: Node | null): AnchorHost | null {
  const el = node instanceof Element ? node : node?.parentElement;
  if (!el) return null;
  const msg = el.closest<HTMLElement>('[data-teacher-message]');
  if (msg) {
    const id = msg.dataset.messageId;
    return id ? { el: msg, anchor: (plain, start, end) => ({ messageId: id, ...textQuote(plain, start, end) }) } : null;
  }
  const layer = el.closest<HTMLElement>('[data-paper-text]');
  const paperId = layer?.dataset.paperId;
  const page = Number(layer?.dataset.page);
  if (!layer || !paperId || !Number.isInteger(page) || page < 1) return null;
  return { el: layer, anchor: (plain, start, end) => ({ kind: 'paper', paperId, page, ...textQuote(plain, start, end) }) };
}
