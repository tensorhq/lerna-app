/**
 * The formatted view of a Markdown file (`[data-md-text]`): its block elements carry the source lines they
 * came from (`data-ls` / `data-le`), so code anchors (line ranges of the file) map to blocks and back.
 */

const SOURCES = new WeakMap<Element, string>();
/** Records the file's text for a formatted view, so a selection in it can be anchored to the source lines. */
export function setSource(el: Element, text: string) { SOURCES.set(el, text); }
export function sourceOf(el: Element): string | null { return SOURCES.get(el) ?? null; }

type Block = { el: HTMLElement; ls: number; le: number };

function blocks(container: HTMLElement): Block[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-ls][data-le]'))
    .map((el) => ({ el, ls: Number(el.dataset.ls), le: Number(el.dataset.le) }))
    .filter((b) => Number.isInteger(b.ls) && Number.isInteger(b.le));
}

/** The innermost blocks (in document order) that touch source lines [start, end]. */
export function blocksFor(container: HTMLElement, start: number, end: number): HTMLElement[] {
  const hit = blocks(container).filter((b) => b.ls <= end && b.le >= start).map((b) => b.el);
  return hit.filter((el) => !hit.some((o) => o !== el && el.contains(o)));
}

/** The block a node sits in (the innermost), or null outside any. */
function blockOf(container: HTMLElement, node: Node): HTMLElement | null {
  const el = node instanceof Element ? node : node.parentElement;
  const b = el?.closest<HTMLElement>('[data-ls][data-le]');
  return b && container.contains(b) ? b : null;
}

/** The source lines a range in the formatted view covers: from its first block's first line to its last block's last. */
export function linesOfRange(container: HTMLElement, r: Range): { start: number; end: number } | null {
  const a = blockOf(container, r.startContainer), b = blockOf(container, r.endContainer);
  if (!a || !b) return null;
  const start = Math.min(Number(a.dataset.ls), Number(b.dataset.ls));
  const end = Math.max(Number(a.dataset.le), Number(b.dataset.le));
  return { start, end };
}

/** A range over the blocks that show source lines [start, end] (null when none does). */
export function rangeForLines(container: HTMLElement, start: number, end: number): Range | null {
  const hit = blocksFor(container, start, end);
  if (!hit.length) return null;
  const r = container.ownerDocument.createRange();
  r.setStart(hit[0], 0);
  const last = hit[hit.length - 1];
  r.setEnd(last, last.childNodes.length);
  return r;
}

/** The first source line of the block at or below `y` (client coordinates), for "where the reader is". */
export function lineAtY(container: HTMLElement, y: number): number | null {
  const all = blocks(container).filter((b) => !b.el.querySelector('[data-ls]'));
  for (const b of all) if (b.el.getBoundingClientRect().bottom > y) return b.ls;
  return all.length ? all[all.length - 1].ls : null;
}

/** [startOffset, endOffset) in `source` of lines [start, end] (the end excludes the last line's `\n`). */
export function lineSpan(source: string, start: number, end: number): { start: number; end: number } {
  let s = 0;
  for (let n = 1; n < start; n++) { const i = source.indexOf('\n', s); if (i < 0) return { start: source.length, end: source.length }; s = i + 1; }
  let e = s;
  for (let n = start; n <= end; n++) { const i = source.indexOf('\n', e); if (i < 0) { e = source.length; break; } e = n === end ? i : i + 1; }
  return { start: s, end: e };
}
