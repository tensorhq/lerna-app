'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { pdfjs } from '@/lib/paper/client/pdfjs';
import { fitScale, keepCanvases, keepRadius, sameScale, positionOf, scrollFor, stepZoom } from '@/lib/paper/client/viewer';
import { findQuote, type PaperHit } from '@/lib/paper/quote';
import { plainText, rangeFromOffsets } from '@/lib/anchor/textQuote';
import { supportsHighlights } from '@/components/useAnchors';

/** A quote hit may carry the quoted text, which is re-found in the rendered text layer (its text can differ a little from pages.json). */
export type RevealTarget = (PaperHit & { quote?: string }) | { page: number };
export type PaperViewHandle = {
  reveal(hit: RevealTarget): void;
  /** One zoom step in (1) or out (-1), or back to fit-to-width (null). */
  zoom(step: 1 | -1 | null): void;
  /** Scrolls page `n` (1-based) to the top. */
  goToPage(n: number): void;
};
/** What the toolbar shows: the page at the top of the view, the page count, and whether the pages fit the width. */
export type PaperStatus = { page: number; pages: number; fit: boolean };
type Size = { w: number; h: number };
type CanvasEntry = { shown: HTMLCanvasElement | null; key: number; task: { cancel(): void } | null };

const FLASH_MS = 1600;
const PAGE_PAD = 32;

export const PaperView = forwardRef<PaperViewHandle, {
  paperId: string;
  scrollerRef: RefObject<HTMLElement | null>;
  onLayout: (key: string) => void;
  /** Width of the scroller not available to the pages (the pin gutter beside them), for fit-to-width. */
  reserve?: number;
  onStatus?: (s: PaperStatus) => void;
}>(function PaperView({ paperId, scrollerRef, onLayout, reserve = 0, onStatus }, ref) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | null>(null); // null = fit to width
  const [width, setWidth] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef(new Map<number, PDFPageProxy>());
  const visible = useRef(new Set<number>());
  const canvases = useRef(new Map<number, CanvasEntry>());
  const textDone = useRef(new Set<number>());
  const pending = useRef<{ hit: RevealTarget } | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutSeq = useRef(0);
  const onLayoutRef = useRef(onLayout); onLayoutRef.current = onLayout;
  const anchor = useRef<{ page: number; offset: number } | null>(null);

  const scale = zoom ?? (sizes.length && width ? fitScale(width, sizes[0].w, PAGE_PAD) : 1);
  const scaleRef = useRef(scale); scaleRef.current = scale;
  const widthRef = useRef(width); widthRef.current = width;
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const sizesRef = useRef(sizes); sizesRef.current = sizes;

  // Load the document and every page's base size.
  useEffect(() => {
    let dead = false;
    let task: PDFDocumentLoadingTask | null = null;
    const pages = pagesRef.current;
    setPdf(null); setSizes([]); setError(null);
    (async () => {
      const { getDocument } = await pdfjs();
      if (dead) return;
      task = getDocument({ url: `/api/papers/${encodeURIComponent(paperId)}/pdf` });
      const doc = await task.promise;
      if (dead) { void task.destroy(); return; }
      const out: Size[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        if (dead) { void task.destroy(); return; }
        pages.set(n, page);
        const v = page.getViewport({ scale: 1 });
        out.push({ w: v.width, h: v.height });
      }
      if (dead) { void task.destroy(); return; }
      setPdf(doc); setSizes(out);
    })().catch((e) => { if (!dead) setError(e instanceof Error ? e.message : String(e)); });
    return () => {
      dead = true;
      pages.clear();
      void task?.destroy();
    };
  }, [paperId]);

  // Fit-to-width follows the scroller's visible width minus `reserve` (the pin gutter beside the pages).
  // Not the column's own width: zoomed in, the column grows with the pages and the scroller scrolls sideways.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    // Floored, so a fitted page never overflows the column by a rounding fraction (a stray sideways scrollbar).
    const measure = () => Math.max(0, Math.floor(el.clientWidth) - reserve);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const apply = () => {
      timer = null;
      const w = measure();
      if (w === widthRef.current) return;
      // Capture the place while the old layout is still in place.
      if (zoomRef.current === null && sizesRef.current.length) {
        const next = fitScale(w, sizesRef.current[0].w, PAGE_PAD);
        if (!sameScale(next, scaleRef.current)) {
          const g = geometry();
          anchor.current = positionOf(g.tops, g.heights, scrollerRef.current?.scrollTop ?? 0);
        }
      }
      setWidth(w);
    };
    // Now (a gutter opening or closing re-fits at once, keeping the place), then on resizes, debounced.
    apply();
    const ro = new ResizeObserver(() => { if (timer) clearTimeout(timer); timer = setTimeout(apply, 150); });
    ro.observe(el);
    return () => { ro.disconnect(); if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollerRef, pdf, reserve]);

  const geometry = useCallback(() => {
    const scroller = scrollerRef.current, root = rootRef.current;
    const tops: number[] = [], heights: number[] = [];
    if (!scroller || !root) return { tops, heights };
    const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
    root.querySelectorAll<HTMLElement>('[data-paper-page]').forEach((s) => {
      const r = s.getBoundingClientRect();
      tops.push(r.top - base); heights.push(r.height);
    });
    return { tops, heights };
  }, [scrollerRef]);

  // Keep the reader's place while the pages change size.
  const changeZoom = (next: number | null) => {
    const el = scrollerRef.current;
    const target = next ?? (sizes.length && width ? fitScale(width, sizes[0].w, PAGE_PAD) : 1);
    if (el && !sameScale(target, scale)) { const g = geometry(); anchor.current = positionOf(g.tops, g.heights, el.scrollTop); }
    setZoom(next);
  };
  const changeRef = useRef(changeZoom); changeRef.current = changeZoom;
  const scaleKey = Math.round(scale * 1000);
  useLayoutEffect(() => {
    const el = scrollerRef.current, a = anchor.current;
    anchor.current = null;
    if (!el || !a) return;
    const g = geometry();
    if (g.tops.length) el.scrollTop = scrollFor(g.tops, g.heights, a);
  }, [scaleKey, scrollerRef, geometry]);

  const dpr = () => Math.min(2, window.devicePixelRatio || 1);

  const dropCanvas = (n: number) => {
    const c = canvases.current.get(n);
    if (!c) return;
    c.task?.cancel();
    c.shown?.remove();
    canvases.current.delete(n);
  };

  // A canvas is drawn off-screen and swapped in when done, so a zoom or resize never shows a blank page.
  const drawCanvas = useCallback((n: number) => {
    const page = pagesRef.current.get(n);
    const section = rootRef.current?.querySelector<HTMLElement>(`[data-paper-page="${n}"]`);
    if (!page || !section) return;
    const key = Math.round(scaleRef.current * 1000);
    const cur = canvases.current.get(n);
    if (cur && cur.key === key) return;
    cur?.task?.cancel();
    const viewport = page.getViewport({ scale: scaleRef.current * dpr() });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
    canvas.style.width = '100%'; canvas.style.height = '100%';
    const task = page.render({ canvas, viewport });
    const entry: CanvasEntry = { shown: cur?.shown ?? null, key, task: task as unknown as { cancel(): void } };
    canvases.current.set(n, entry);
    task.promise.then(() => {
      if (canvases.current.get(n) !== entry) return;
      entry.shown?.remove();
      section.insertBefore(canvas, section.firstChild);
      entry.shown = canvas; entry.task = null;
    }, () => { /* cancelled */ });
  }, []);

  const syncCanvases = useCallback(() => {
    if (!pdf) return;
    const vis = [...visible.current].sort((a, b) => a - b);
    const s0 = sizesRef.current[0];
    const px = s0 ? s0.w * s0.h * (scaleRef.current * dpr()) ** 2 : 0;
    const keep = keepCanvases(vis, pdf.numPages, keepRadius(px));
    for (const n of [...canvases.current.keys()]) if (!keep.has(n)) dropCanvas(n);
    for (const n of vis) drawCanvas(n);
  }, [pdf, drawCanvas]);

  // Canvases follow what is near the view.
  useEffect(() => {
    const root = rootRef.current, scroller = scrollerRef.current;
    if (!pdf || !root) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const n = Number((e.target as HTMLElement).dataset.paperPage);
        if (e.isIntersecting) visible.current.add(n); else visible.current.delete(n);
      }
      syncCanvases();
    }, { root: scroller, rootMargin: '150% 0px' });
    root.querySelectorAll('[data-paper-page]').forEach((s) => io.observe(s));
    return () => { io.disconnect(); visible.current.clear(); for (const n of [...canvases.current.keys()]) dropCanvas(n); };
  }, [pdf, scrollerRef, syncCanvases]);

  const flash = useCallback((hit: RevealTarget) => {
    const layer = rootRef.current?.querySelector<HTMLElement>(`[data-paper-text][data-page="${hit.page}"]`);
    const scroller = scrollerRef.current;
    if (!layer || !scroller || !('start' in hit)) return;
    const text = plainText(layer);
    const quote = 'quote' in hit ? hit.quote : undefined;
    const found = (quote ? findQuote([text], quote) : null) ?? { start: hit.start, end: hit.end };
    const range = rangeFromOffsets(layer, Math.min(found.start, text.length), Math.min(found.end, text.length));
    const rect = range.getBoundingClientRect();
    if (rect.height) {
      const top = rect.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      scroller.scrollTo({ top: Math.max(0, top - scroller.clientHeight / 3) });
      // Zoomed wider than the view: bring the passage into view sideways too.
      if (scroller.scrollWidth > scroller.clientWidth) {
        const sr = scroller.getBoundingClientRect();
        if (rect.left < sr.left || rect.right > sr.right - reserve) scroller.scrollLeft += rect.left - sr.left - 24;
      }
    }
    if (!supportsHighlights()) return;
    const reg = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;
    const H = (globalThis as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight;
    reg.set('paper-flash', new H(range));
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => reg.delete('paper-flash'), FLASH_MS);
  }, [scrollerRef, reserve]);

  useImperativeHandle(ref, () => ({
    reveal(hit) {
      const scroller = scrollerRef.current;
      const g = geometry();
      if (!scroller || !g.tops.length) return;
      const i = Math.min(g.tops.length, Math.max(1, hit.page)) - 1;
      scroller.scrollTo({ top: Math.max(0, g.tops[i] - 8) });
      if (!('start' in hit)) { pending.current = null; return; }
      if (textDone.current.has(hit.page)) { pending.current = null; flash(hit); }
      else pending.current = { hit };
    },
    zoom(step) { changeRef.current(step === null ? null : stepZoom(scaleRef.current, step)); },
    goToPage(n) {
      const scroller = scrollerRef.current;
      const g = geometry();
      if (!scroller || !g.tops.length) return;
      scroller.scrollTo({ top: Math.max(0, g.tops[Math.min(g.tops.length, Math.max(1, n)) - 1] - 8) });
    },
  }), [scrollerRef, geometry, flash]);

  // The toolbar's status: the page at the top of the view (updated on scroll, once a frame) and fit or not.
  const onStatusRef = useRef(onStatus); onStatusRef.current = onStatus;
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !sizes.length) return;
    let frame = 0;
    const report = () => {
      frame = 0;
      const g = geometry();
      // The page under the upper third of the view: the one being read, even with a page break near the top.
      const page = g.tops.length ? positionOf(g.tops, g.heights, el.scrollTop + el.clientHeight / 3).page : 1;
      onStatusRef.current?.({ page, pages: sizes.length, fit: zoom === null });
    };
    report();
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(report); };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => { el.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame); };
  }, [scrollerRef, geometry, sizes.length, zoom, scaleKey]);

  // Text layers for every page, in order; rebuilt when the scale changes.
  useEffect(() => {
    const root = rootRef.current;
    if (!pdf || !root) return;
    const seq = ++layoutSeq.current;
    textDone.current.clear();
    syncCanvases();
    let dead = false;
    onLayoutRef.current(`${paperId}:${scaleKey}:zoom`);
    (async () => {
      const { TextLayer } = await pdfjs();
      for (let n = 1; n <= pdf.numPages; n++) {
        if (dead) return;
        const page = pagesRef.current.get(n);
        const layer = root.querySelector<HTMLElement>(`[data-paper-text][data-page="${n}"]`);
        if (!page || !layer) continue;
        layer.replaceChildren();
        const viewport = page.getViewport({ scale: scaleRef.current });
        await new TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport }).render();
        if (dead) return;
        textDone.current.add(n);
        const p = pending.current;
        if (p && 'start' in p.hit && p.hit.page === n) { pending.current = null; flash(p.hit); }
        onLayoutRef.current(`${paperId}:${scaleKey}:${n}`);
      }
    })().catch(() => {});
    return () => { dead = true; if (layoutSeq.current === seq) layoutSeq.current++; };
  }, [pdf, scaleKey, paperId, syncCanvases, flash]);

  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
    if (supportsHighlights()) (CSS as unknown as { highlights: Map<string, unknown> }).highlights.delete('paper-flash');
  }, []);

  if (error) return <div className="paper-view" ref={rootRef}><p className="paper-error" role="alert">Couldn’t open the PDF. {error}</p></div>;
  if (!pdf) return <div className="paper-view" ref={rootRef}><p className="paper-loading">Opening the paper<span className="dots" aria-hidden /></p></div>;

  return (
    <div className="paper-view" ref={rootRef}>
      <div className="paper-pages">
        {sizes.map((s, i) => {
          const n = i + 1;
          return (
            <section
              key={n}
              className="paper-page"
              data-paper-page={n}
              style={{ width: s.w * scale, height: s.h * scale, ['--scale-factor' as string]: scale, ['--total-scale-factor' as string]: scale }}
            >
              <div className="textLayer" data-paper-text="" data-paper-id={paperId} data-page={n} />
            </section>
          );
        })}
      </div>
    </div>
  );
});
