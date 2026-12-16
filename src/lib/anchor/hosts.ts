import { linesOfRange, lineSpan, sourceOf } from '@/lib/anchor/mdBlocks';
import { offsetsFromRange, rangeFromOffsets, textQuote } from '@/lib/anchor/textQuote';
import { isCodeAnchor, isMessageAnchor, isPaperAnchor, type Anchor, type CodeAnchor } from '@/lib/types';

/**
 * Anchor hosts: the elements whose `plainText` anchors are offsets into. A finished teacher message
 * (`[data-teacher-message][data-message-id]`), a PDF page's text layer
 * (`[data-paper-text][data-paper-id][data-page]`) or an open file's lines (`[data-code-text][data-repo-id][data-path]`,
 * whose plain text is the file's text, one `\n` after each line). A Markdown file shown formatted
 * (`[data-md-text][data-repo-id][data-path]`) is a host too: its anchors are code anchors on the source lines its
 * blocks came from.
 */

/** The element under `surface` that `a` is anchored in, or null when it isn't rendered. */
export function hostFor(surface: HTMLElement, a: Anchor): HTMLElement | null {
  if (isPaperAnchor(a)) {
    return surface.querySelector<HTMLElement>(
      `[data-paper-text][data-paper-id="${CSS.escape(a.paperId)}"][data-page="${a.page}"]`,
    );
  }
  if (isCodeAnchor(a)) {
    return surface.querySelector<HTMLElement>(
      `:is([data-code-text], [data-md-text])[data-repo-id="${CSS.escape(a.repoId)}"][data-path="${CSS.escape(a.path)}"]`,
    );
  }
  if (!isMessageAnchor(a)) return null;
  return surface.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(a.messageId)}"]`);
}

export type AnchorHost = {
  el: HTMLElement;
  anchor(plain: string, start: number, end: number): Anchor;
  /** Widens a selected span before it is anchored (code: to whole lines). */
  snap?(plain: string, start: number, end: number): { start: number; end: number };
};

/** [start, end) widened to the whole lines it touches (the end excludes the last line's `\n`). */
export function snapToLines(plain: string, start: number, end: number): { start: number; end: number } {
  const s = plain.lastIndexOf('\n', start - 1) + 1;
  const nl = plain.indexOf('\n', Math.max(s, end - 1));
  return { start: s, end: nl < 0 ? plain.length : nl };
}

const lineAt = (plain: string, offset: number) => {
  let n = 1;
  for (let i = plain.indexOf('\n'); i !== -1 && i < offset; i = plain.indexOf('\n', i + 1)) n++;
  return n;
};

/** A code anchor on the whole lines [start, end) of a file's text covers (32 characters of context each side). */
export function codeAnchor(repoId: string, path: string, plain: string, start: number, end: number): CodeAnchor {
  const span = snapToLines(plain, start, end);
  const q = textQuote(plain, span.start, span.end);
  // Lines from the whole span: `exact` may be cut to the server's limit, the range is still what was selected.
  const startLine = lineAt(plain, span.start);
  return { kind: 'code', repoId, path, startLine, endLine: lineAt(plain, span.end), ...q };
}

/** The anchor host containing `node`, if any. A streaming message (no id yet) is not a host. */
export function anchorHost(node: Node | null): AnchorHost | null {
  const el = node instanceof Element ? node : node?.parentElement;
  if (!el) return null;
  const msg = el.closest<HTMLElement>('[data-teacher-message]');
  if (msg) {
    const id = msg.dataset.messageId;
    return id ? { el: msg, anchor: (plain, start, end) => ({ messageId: id, ...textQuote(plain, start, end) }) } : null;
  }
  const code = el.closest<HTMLElement>('[data-code-text]');
  if (code) {
    const { repoId, path } = code.dataset;
    if (!repoId || !path) return null;
    return { el: code, anchor: (plain, start, end) => codeAnchor(repoId, path, plain, start, end), snap: snapToLines };
  }
  const md = el.closest<HTMLElement>('[data-md-text]');
  if (md) {
    const { repoId, path } = md.dataset;
    const source = sourceOf(md);
    if (!repoId || !path || source === null) return null;
    const lines = (start: number, end: number) => linesOfRange(md, rangeFromOffsets(md, start, end));
    return {
      el: md,
      anchor(plain, start, end) {
        const l = lines(start, end);
        if (!l) return { kind: 'code', repoId, path, startLine: 1, endLine: 1, ...textQuote(plain, start, end) };
        const span = lineSpan(source, l.start, l.end);
        return codeAnchor(repoId, path, source, span.start, span.end);
      },
      // Widened to the whole blocks it touches, so what is highlighted is what the anchor covers.
      snap(plain, start, end) {
        const r = rangeFromOffsets(md, start, end);
        const a = (r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement)?.closest<HTMLElement>('[data-ls]');
        const b = (r.endContainer instanceof Element ? r.endContainer : r.endContainer.parentElement)?.closest<HTMLElement>('[data-ls]');
        if (!a || !b || !md.contains(a) || !md.contains(b)) return { start, end };
        const wide = md.ownerDocument.createRange();
        wide.setStart(a, 0);
        wide.setEnd(b, b.childNodes.length);
        const off = offsetsFromRange(md, wide);
        return off && off.end > off.start ? off : { start, end };
      },
    };
  }
  const layer = el.closest<HTMLElement>('[data-paper-text]');
  const paperId = layer?.dataset.paperId;
  const page = Number(layer?.dataset.page);
  if (!layer || !paperId || !Number.isInteger(page) || page < 1) return null;
  return { el: layer, anchor: (plain, start, end) => ({ kind: 'paper', paperId, page, ...textQuote(plain, start, end) }) };
}
