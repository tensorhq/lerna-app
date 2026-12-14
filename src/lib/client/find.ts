/**
 * Find in page: the pure parts. Which text is searchable, where a query matches (across inline
 * elements, never across blocks), stepping through matches, and keeping the current match when the
 * page changes underneath (streaming replies, notes polling).
 */

export type FindMatch = { startNode: Text; startOffset: number; endNode: Text; endOffset: number };
export type FindAction = 'open' | 'next' | 'prev';

/**
 * Never searched: the find bar itself, form fields and the composer, the ask popover, KaTeX's
 * invisible MathML copy of every formula, the sticky headers, and anything marked data-find-skip.
 */
export const FIND_SKIP = [
  'script', 'style', 'noscript', 'template', 'textarea', 'input', 'select', 'option',
  '.katex-mathml', '.composer', '.find-bar', 'form.ask', '[data-find-skip]', 'header.outline', 'header.book-bar',
].join(', ');

function displayedNone(el: Element): boolean {
  if (el.hasAttribute('hidden')) return true;
  const view = el.ownerDocument.defaultView;
  return !!view && view.getComputedStyle(el).display === 'none';
}

function invisible(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (!view) return false;
  const v = view.getComputedStyle(el).visibility;
  return v === 'hidden' || v === 'collapse';
}

/** Searchable text nodes under `root`, in document order. */
export function collectTextNodes(root: Element): Text[] {
  const out: Text[] = [];
  const doc = root.ownerDocument;
  const seen = new Map<Element, boolean>();
  const walker = doc.createTreeWalker(root, 1 /* SHOW_ELEMENT */ | 4 /* SHOW_TEXT */, {
    acceptNode(n) {
      if (n.nodeType === 1) {
        const el = n as Element;
        return el.matches(FIND_SKIP) || displayedNone(el) ? 2 /* FILTER_REJECT */ : 3 /* FILTER_SKIP */;
      }
      const t = n as Text;
      if (!t.data) return 3;
      const parent = t.parentElement;
      if (!parent) return 1;
      let hidden = seen.get(parent);
      if (hidden === undefined) { hidden = invisible(parent); seen.set(parent, hidden); }
      return hidden ? 3 : 1 /* FILTER_ACCEPT */;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

const BLOCK = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'BUTTON', 'CAPTION', 'DD', 'DETAILS', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR',
  'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD',
  'TR', 'UL',
]);

function blockOf(t: Text): Element | null {
  for (let el = t.parentElement; el; el = el.parentElement) if (BLOCK.has(el.tagName)) return el;
  return null;
}

/** Lowercases one character at a time, keeping any whose lowercase has another length (offsets stay put). */
function fold(s: string): string {
  let out = '';
  for (const ch of s) {
    const lo = ch.toLowerCase();
    out += lo.length === ch.length ? lo : ch;
  }
  return out;
}

const WS = /\s/;

/** Normalizes a query the way the page text is: case folded, whitespace runs as one space. */
function normalizeQuery(q: string): string {
  return fold(q).replace(/\s+/g, ' ');
}

/**
 * Every non-overlapping, case-insensitive match of `query` in `nodes`. Text joins across inline
 * elements; a block boundary (or a <br>) separates, so matches never span paragraphs or list items.
 */
export function findMatches(nodes: Text[], query: string): FindMatch[] {
  const q = normalizeQuery(query);
  if (!q) return [];
  // The page text, folded and with whitespace collapsed, plus where each character came from.
  let hay = '';
  const nodeAt: number[] = [];
  const offAt: number[] = [];
  let prevBlock: Element | null | undefined;
  let prevNode: Text | null = null;
  let lastWasSpace = true;
  nodes.forEach((t, ni) => {
    const block = blockOf(t);
    const brBetween = prevNode && hasBreakBetween(prevNode, t);
    if (prevBlock !== undefined && (block !== prevBlock || brBetween)) { hay += '\n'; nodeAt.push(-1); offAt.push(-1); lastWasSpace = true; }
    prevBlock = block;
    prevNode = t;
    const folded = fold(t.data);
    for (let i = 0; i < folded.length; i++) {
      const c = folded[i];
      if (WS.test(c)) {
        if (lastWasSpace) continue;
        hay += ' ';
        lastWasSpace = true;
      } else {
        hay += c;
        lastWasSpace = false;
      }
      nodeAt.push(ni);
      offAt.push(i);
    }
  });
  const out: FindMatch[] = [];
  for (let i = hay.indexOf(q); i !== -1; i = hay.indexOf(q, i + q.length)) {
    const j = i + q.length - 1;
    out.push({
      startNode: nodes[nodeAt[i]], startOffset: offAt[i],
      endNode: nodes[nodeAt[j]], endOffset: offAt[j] + 1,
    });
  }
  return out;
}

/** A <br> between two text nodes of the same block breaks the line, so it separates like a block. */
function hasBreakBetween(a: Text, b: Text): boolean {
  if (a.parentElement === b.parentElement && a.nextSibling === b) return false;
  for (let n: Node | null = nextInOrder(a); n && n !== b; n = nextInOrder(n)) if (n.nodeName === 'BR') return true;
  return false;
}

function nextInOrder(n: Node): Node | null {
  if (n.firstChild) return n.firstChild;
  for (let c: Node | null = n; c; c = c.parentNode) if (c.nextSibling) return c.nextSibling;
  return null;
}

/** The index after stepping `d` from `i` among `n` matches, wrapping; -1 when there are none. */
export function stepIndex(i: number, n: number, d: 1 | -1): number {
  if (n <= 0) return -1;
  if (i < 0) return d === 1 ? 0 : n - 1;
  return (((i + d) % n) + n) % n;
}

const same = (a: FindMatch, b: FindMatch) =>
  a.startNode === b.startNode && a.startOffset === b.startOffset && a.endNode === b.endNode && a.endOffset === b.endOffset;

/**
 * The current index after the matches were recomputed: the same match if it survived (its index may
 * have moved), else the same index, clamped to the new count. -1 when nothing matches.
 */
export function stableIndex(prev: FindMatch[], prevIndex: number, next: FindMatch[]): number {
  if (next.length === 0) return -1;
  const cur = prev[prevIndex];
  if (cur) {
    const k = next.findIndex((m) => same(m, cur));
    if (k !== -1) return k;
  }
  return Math.min(Math.max(prevIndex, 0), next.length - 1);
}

/** ⌘F / ⌘G / ⇧⌘G on macOS, Ctrl-F / Ctrl-G / Shift-Ctrl-G elsewhere. */
export function findAction(e: KeyboardEvent, mac: boolean): FindAction | null {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 'f') return e.shiftKey ? null : 'open';
  if (k === 'g') return e.shiftKey ? 'prev' : 'next';
  return null;
}
