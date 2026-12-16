'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { hostFor } from '@/lib/anchor/hosts';
import { rangeForLines } from '@/lib/anchor/mdBlocks';
import { plainText, rangeFromOffsets, resolveAnchor } from '@/lib/anchor/textQuote';
import { isCodeAnchor, isPaperAnchor, type Anchor, type PinState } from '@/lib/types';

export type Box = { left: number; top: number; width: number; height: number };
/** Geometry of one resolved anchor, in surface coordinates. `found` false: passage not located. */
export type AnchorGeo = { rects: Box[]; top: number; found: boolean };
export type AnchoredPin = { id: string; anchor: Anchor; state: PinState };

export const supportsHighlights = () =>
  typeof CSS !== 'undefined' && 'highlights' in CSS && typeof (globalThis as any).Highlight === 'function';

/** The highlight names one useAnchors paints under: `mg` for lesson messages, `pp` for paper pages. */
const highlightNames = (prefix: string) => [`${prefix}-pin`, `${prefix}-pin-collapsed`, `${prefix}-pin-hover`, `${prefix}-draft`] as const;

/** Which anchor (if any) contains the point (surface coordinates). */
export function hitTest(geo: Record<string, AnchorGeo>, x: number, y: number, pad = 2): string | null {
  for (const [id, g] of Object.entries(geo))
    for (const r of g.rects)
      if (x >= r.left - pad && x <= r.left + r.width + pad && y >= r.top - pad && y <= r.top + r.height + pad) return id;
  return null;
}

/**
 * Re-resolves every visible anchor against its rendered host under the surface (a teacher message or a
 * PDF page's text layer; text-quote anchoring over `plainText`, never textContent), returns their
 * geometry, and paints them with the CSS Custom Highlight API under `${prefix}-pin…` / `${prefix}-draft`.
 * Re-runs on every change of `key`, on resize of the surface, and once fonts load.
 */
export function useAnchors(
  surfaceRef: RefObject<HTMLElement | null>,
  pins: AnchoredPin[],
  key: string,
  hoveredId: string | null,
  draft: Range | null,
  prefix = 'mg',
): Record<string, AnchorGeo> {
  const [geo, setGeo] = useState<Record<string, AnchorGeo>>({});
  const ranges = useRef(new Map<string, Range>());
  // Bumped on every compute: ranges may point at fresh DOM nodes even when geometry is unchanged.
  const [version, setVersion] = useState(0);
  const pinsRef = useRef(pins);
  pinsRef.current = pins;

  const compute = useCallback(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const base = surface.getBoundingClientRect();
    const plains = new Map<HTMLElement, string>();
    const next: Record<string, AnchorGeo> = {};
    const nextRanges = new Map<string, Range>();
    for (const p of pinsRef.current) {
      const el = hostFor(surface, p.anchor);
      if (!el) continue;
      // A Markdown file shown formatted: the anchor's lines map to the blocks that show them.
      if (el.hasAttribute('data-md-text') && isCodeAnchor(p.anchor)) {
        const range = rangeForLines(el, p.anchor.startLine, p.anchor.endLine);
        if (!range) { next[p.id] = { rects: [], top: el.getBoundingClientRect().top - base.top, found: false }; continue; }
        nextRanges.set(p.id, range);
        const rects = Array.from(range.getClientRects())
          .filter((r) => r.width > 0.5 && r.height > 0.5)
          .map((r) => ({ left: r.left - base.left, top: r.top - base.top, width: r.width, height: r.height }));
        next[p.id] = { rects, top: rects.length ? Math.min(...rects.map((r) => r.top)) : range.getBoundingClientRect().top - base.top, found: true };
        continue;
      }
      let plain = plains.get(el);
      if (plain === undefined) { plain = plainText(el); plains.set(el, plain); }
      // A page's text layer not rendered yet (or being rebuilt for a zoom): place the pin once it is.
      if (!plain && isPaperAnchor(p.anchor)) continue;
      const off = resolveAnchor(plain, p.anchor);
      if (!off) {
        next[p.id] = { rects: [], top: el.getBoundingClientRect().top - base.top, found: false };
        continue;
      }
      const range = rangeFromOffsets(el, off.start, off.end);
      nextRanges.set(p.id, range);
      const rects = Array.from(range.getClientRects())
        .filter((r) => r.width > 0.5 && r.height > 0.5)
        .map((r) => ({ left: r.left - base.left, top: r.top - base.top, width: r.width, height: r.height }));
      next[p.id] = { rects, top: rects.length ? Math.min(...rects.map((r) => r.top)) : el.getBoundingClientRect().top - base.top, found: true };
    }
    ranges.current = nextRanges;
    setVersion((v) => v + 1);
    setGeo((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [surfaceRef]);

  // After every relevant re-render (new messages, streaming text, pins added/removed/state).
  useLayoutEffect(() => { compute(); }, [compute, key]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const ro = new ResizeObserver(() => compute());
    ro.observe(surface);
    window.addEventListener('resize', compute);
    void document.fonts?.ready.then(() => compute());
    return () => { ro.disconnect(); window.removeEventListener('resize', compute); };
  }, [compute, surfaceRef]);

  // Paint. Ranges are rebuilt on every compute, so this follows geometry changes too.
  useEffect(() => {
    if (!supportsHighlights()) return;
    const H = (globalThis as any).Highlight;
    const reg = (CSS as any).highlights as Map<string, unknown>;
    const open: Range[] = [], collapsed: Range[] = [], hover: Range[] = [];
    for (const p of pins) {
      const r = ranges.current.get(p.id);
      if (!r || p.state === 'closed') continue;
      (p.state === 'collapsed' ? collapsed : open).push(r);
      if (p.id === hoveredId) hover.push(r);
    }
    const hoverHl = new H(...hover);
    hoverHl.priority = 2;
    const draftHl = new H(...(draft ? [draft] : []));
    draftHl.priority = 3;
    const [pin, pinCollapsed, pinHover, draftName] = highlightNames(prefix);
    reg.set(pin, new H(...open));
    reg.set(pinCollapsed, new H(...collapsed));
    reg.set(pinHover, hoverHl);
    reg.set(draftName, draftHl);
  }, [version, pins, hoveredId, draft, prefix]);

  useEffect(() => () => {
    if (supportsHighlights()) for (const n of highlightNames(prefix)) ((CSS as any).highlights as Map<string, unknown>).delete(n);
  }, [prefix]);

  return geo;
}
