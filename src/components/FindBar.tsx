'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supportsHighlights } from '@/components/useAnchors';
import { collectTextNodes, findAction, findMatches, stableIndex, stepIndex, type FindAction, type FindMatch } from '@/lib/client/find';

// Distinct from the pin anchors' highlights (mg-*), which this never touches.
const HL_ALL = 'find';
const HL_CURRENT = 'find-current';
const STICKY = 'header.outline, header.book-bar';

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function toRange(m: FindMatch): Range {
  const r = document.createRange();
  r.setStart(m.startNode, m.startOffset);
  r.setEnd(m.endNode, m.endOffset);
  return r;
}

/** Bottom edge of the sticky header (lesson outline or book bar), 0 when there is none. */
function headerBottom(): number {
  let b = 0;
  for (const el of document.querySelectorAll(STICKY)) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.top <= 1) b = Math.max(b, r.bottom);
  }
  return b;
}

/** Centers the range in the visible area (below the sticky header), smoothly. */
function reveal(range: Range) {
  const node = range.startContainer.parentElement;
  // Inner scrollers first (e.g. a long side thread), then the window.
  for (let el = node; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const oy = getComputedStyle(el).overflowY;
    if (oy !== 'auto' && oy !== 'scroll') continue;
    const box = el.getBoundingClientRect();
    const r = range.getBoundingClientRect();
    el.scrollBy({ top: (r.top + r.bottom) / 2 - (box.top + box.bottom) / 2, behavior: 'smooth' });
  }
  const r = range.getBoundingClientRect();
  const top = headerBottom();
  window.scrollBy({ top: (r.top + r.bottom) / 2 - (top + window.innerHeight) / 2, behavior: 'smooth' });
}

/**
 * Find in page (⌘F / Ctrl-F), painted with the CSS Custom Highlight API. Mounted once for every
 * page. Where the API is missing, the keys pass through to the browser's own find. In the desktop
 * app the Edit menu sends `lerna:find` events (detail: open | next | prev).
 */
export function FindBar() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(-1);
  const [top, setTop] = useState(12);
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const matches = useRef<FindMatch[]>([]);
  const indexRef = useRef(-1);
  const openRef = useRef(false);
  openRef.current = open;
  const queryRef = useRef('');
  queryRef.current = query;
  // In the desktop app one keystroke can arrive twice: as a keydown here and as the Edit menu's
  // accelerator. Whichever comes second within a moment is dropped.
  const last = useRef<{ action: FindAction; at: number; from: 'key' | 'menu' } | null>(null);
  const echo = (action: FindAction, from: 'key' | 'menu') => {
    const l = last.current, now = performance.now();
    last.current = { action, at: now, from };
    return !!l && l.from !== from && l.action === action && now - l.at < 250;
  };

  const paint = useCallback((scroll: boolean) => {
    if (!supportsHighlights()) return;
    const H = (globalThis as any).Highlight;
    const reg = (CSS as any).highlights as Map<string, unknown>;
    const all = new H(...matches.current.map(toRange));
    all.priority = 4;
    const curMatch = matches.current[indexRef.current];
    const curRange = curMatch ? toRange(curMatch) : null;
    const cur = new H(...(curRange ? [curRange] : []));
    cur.priority = 5;
    reg.set(HL_ALL, all);
    reg.set(HL_CURRENT, cur);
    if (scroll && curRange) reveal(curRange);
  }, []);

  const clear = useCallback(() => {
    matches.current = [];
    indexRef.current = -1;
    if (!supportsHighlights()) return;
    const reg = (CSS as any).highlights as Map<string, unknown>;
    reg.delete(HL_ALL);
    reg.delete(HL_CURRENT);
  }, []);

  const setCurrent = (i: number) => { indexRef.current = i; setIndex(i); };

  /** Recomputes the matches. `fresh`: a new query, so start at the first match in view; else keep the current one. */
  const search = useCallback((fresh: boolean) => {
    const q = queryRef.current;
    const prev = matches.current;
    const next = q ? findMatches(collectTextNodes(document.body), q) : [];
    matches.current = next;
    let i: number;
    if (fresh) {
      const below = headerBottom();
      i = next.findIndex((m) => toRange(m).getBoundingClientRect().bottom >= below);
      if (i === -1 && next.length) i = 0;
    } else {
      i = stableIndex(prev, indexRef.current, next);
    }
    indexRef.current = i;
    setIndex(i);
    setCount(next.length);
    paint(fresh);
  }, [paint]);

  const step = useCallback((d: 1 | -1) => {
    const n = matches.current.length;
    if (!n) return;
    setCurrent(stepIndex(indexRef.current, n, d));
    paint(true);
  }, [paint]);

  const placeBar = useCallback(() => setTop(Math.round(headerBottom()) + 10), []);

  const act = useCallback((action: FindAction) => {
    if (action === 'open') {
      if (!openRef.current) {
        const a = document.activeElement as HTMLElement | null;
        returnTo.current = a && a !== document.body && !barRef.current?.contains(a) ? a : null;
        placeBar();
        setOpen(true);
      }
      // Focus once rendered (first open) or right away (already open).
      requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select(); });
      return;
    }
    if (!openRef.current) {
      // ⌘G with the bar closed and a previous query: reopen on it, like the browser does.
      if (!queryRef.current) return;
      act('open');
      return;
    }
    step(action === 'next' ? 1 : -1);
  }, [placeBar, step]);

  const close = useCallback(() => {
    setOpen(false);
    clear();
    setCount(0);
    setIndex(-1);
    const back = returnTo.current;
    returnTo.current = null;
    if (back && back.isConnected) back.focus({ preventScroll: true });
  }, [clear]);

  // Keys: only where the Highlight API exists; elsewhere the browser's own find stays.
  useEffect(() => {
    if (!supportsHighlights()) return;
    const mac = isMac();
    const onKey = (e: KeyboardEvent) => {
      const action = findAction(e, mac);
      if (!action) return;
      if (action !== 'open' && !openRef.current && !queryRef.current) return; // let ⌘G through
      e.preventDefault();
      e.stopPropagation();
      if (!echo(action, 'key')) act(action);
    };
    const onMenu = (e: Event) => {
      const action = (e as CustomEvent).detail as FindAction;
      if (action !== 'open' && action !== 'next' && action !== 'prev') return;
      if (!echo(action, 'menu')) act(action);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('lerna:find', onMenu);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('lerna:find', onMenu);
    };
  }, [act]);

  // A new query: search from scratch.
  useEffect(() => {
    if (!open) return;
    search(true);
  }, [open, query, search]);

  // Live pages: refresh (debounced) when the content changes, keeping the current match.
  useEffect(() => {
    if (!open || !supportsHighlights()) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const mo = new MutationObserver((records) => {
      const bar = barRef.current;
      if (bar && records.every((r) => bar.contains(r.target))) return; // our own counter
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; placeBar(); search(false); }, 150);
    });
    mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    window.addEventListener('resize', placeBar);
    return () => { mo.disconnect(); if (timer) clearTimeout(timer); window.removeEventListener('resize', placeBar); };
  }, [open, search, placeBar]);

  useEffect(() => () => clear(), [clear]);

  if (!open) return null;

  const status = !query ? '' : count === 0 ? 'No matches' : `${index + 1}/${count}`;

  return (
    <div ref={barRef} className="find-bar" role="search" style={{ top }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
      // Buttons keep the focus in the field, so Enter keeps stepping.
      onMouseDown={(e) => { if (e.target !== inputRef.current) e.preventDefault(); }}>
      <input
        ref={inputRef}
        type="text"
        aria-label="Find in page"
        placeholder="Find in page"
        spellCheck={false}
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        }}
      />
      <span className={`find-count${query && count === 0 ? ' is-none' : ''}`} aria-live="polite" aria-atomic="true">{status}</span>
      <button type="button" className="find-btn" onClick={() => step(-1)} disabled={count === 0} aria-label="Previous match" title="Previous (⇧↵)">↑</button>
      <button type="button" className="find-btn" onClick={() => step(1)} disabled={count === 0} aria-label="Next match" title="Next (↵)">↓</button>
      <button type="button" className="find-btn" onClick={close} aria-label="Close find" title="Close (Esc)">×</button>
    </div>
  );
}
