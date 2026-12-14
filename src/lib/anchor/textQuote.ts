import type { Anchor, MessageAnchor } from '@/lib/types';

// Text nodes in document order, skipping KaTeX's hidden MathML copy so formulas count once,
// and run UI ([data-anchor-skip]) so highlights never shift.
function textNodes(container: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = container.ownerDocument.createTreeWalker(container, 4 /* SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n.parentElement as Element | null)?.closest('.katex-mathml, [data-anchor-skip]')) continue;
    out.push(n as Text);
  }
  return out;
}

export function plainText(container: HTMLElement): string {
  return textNodes(container).map(t => t.data).join('');
}

/** Longest highlight the server accepts (LIMITS.exact); longer selections are clipped to their start. */
const MAX_EXACT = 2000;

/** The text quote (exact, with `ctx` chars of context each side) of [start, end), clipped to MAX_EXACT. */
export function textQuote(plain: string, start: number, end: number, ctx = 32): { exact: string; prefix: string; suffix: string } {
  end = Math.min(end, start + MAX_EXACT);
  return {
    exact: plain.slice(start, end),
    prefix: plain.slice(Math.max(0, start - ctx), start),
    suffix: plain.slice(end, end + ctx),
  };
}

export function createAnchor(messageId: string, plain: string, start: number, end: number, ctx = 32): MessageAnchor {
  return { messageId, ...textQuote(plain, start, end, ctx) };
}

export function resolveAnchor(plain: string, a: Anchor): { start: number; end: number } | null {
  if (!a.exact) return null;
  let best: { start: number; score: number } | null = null;
  for (let i = plain.indexOf(a.exact); i !== -1; i = plain.indexOf(a.exact, i + 1)) {
    let score = 0;
    for (let k = 1; k <= a.prefix.length && i - k >= 0 && plain[i - k] === a.prefix[a.prefix.length - k]; k++) score++;
    const after = i + a.exact.length;
    for (let k = 0; k < a.suffix.length && after + k < plain.length && plain[after + k] === a.suffix[k]; k++) score++;
    if (!best || score > best.score) best = { start: i, score };
  }
  return best ? { start: best.start, end: best.start + a.exact.length } : null;
}

export function rangeFromOffsets(container: HTMLElement, start: number, end: number): Range {
  const doc = container.ownerDocument;
  const range = doc.createRange();
  const nodes = textNodes(container);
  let pos = 0;
  let startSet = false;
  let lastNode: Text | null = null;
  for (const t of nodes) {
    const len = t.data.length;
    if (!startSet && start < pos + len) { range.setStart(t, start - pos); startSet = true; }
    if (startSet && end <= pos + len) { range.setEnd(t, end - pos); return range; }
    pos += len;
    lastNode = t;
  }
  if (!startSet) {
    if (lastNode) range.setStart(lastNode, lastNode.data.length); else range.setStart(container, 0);
  }
  if (lastNode) range.setEnd(lastNode, lastNode.data.length); else range.setEnd(container, 0);
  return range;
}

function boundaryOffset(container: HTMLElement, nodes: Text[], node: Node, offset: number): number | null {
  if (!container.contains(node)) return null;
  const doc = container.ownerDocument;
  const b = doc.createRange();
  b.setStart(node, offset);
  b.collapse(true);
  let total = 0;
  for (const t of nodes) {
    if (t === node) return total + offset;
    if (b.comparePoint(t, 0) > 0) return total; // t starts after the boundary
    total += t.data.length;
  }
  return total;
}

export function offsetsFromRange(container: HTMLElement, r: Range): { start: number; end: number } | null {
  if (r.collapsed) return null;
  const nodes = textNodes(container);
  const start = boundaryOffset(container, nodes, r.startContainer, r.startOffset);
  const end = boundaryOffset(container, nodes, r.endContainer, r.endOffset);
  if (start === null || end === null || end <= start) return null;
  return { start, end };
}
