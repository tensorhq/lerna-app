'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { positionOf, scrollFor } from '@/lib/paper/client/viewer';

type Pos = { page: number; offset: number };
type Mode = 'lesson' | 'notes';

const SAVE_DELAY = 1000;

/** Page tops/heights (relative to the scroller's content) read from the rendered page sections. */
function geometry(scroller: HTMLElement) {
  const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
  const tops: number[] = [], heights: number[] = [];
  scroller.querySelectorAll<HTMLElement>('[data-paper-page]').forEach((el) => {
    const r = el.getBoundingClientRect();
    tops.push(r.top - base);
    heights.push(r.height);
  });
  return { tops, heights };
}

/**
 * Reopens the paper where the reader left off (once, when `ready`) and saves the PDF position as they read:
 * at most once a second, and on pagehide / tab hide / unmount (keepalive).
 */
export function usePaperPosition({ lessonId, scrollerRef, ready, initial, mode }: {
  lessonId: string;
  scrollerRef: RefObject<HTMLElement | null>;
  ready: boolean;
  initial: Pos | null;
  mode: Mode;
}) {
  const modeRef = useRef(mode); modeRef.current = mode;
  const initialRef = useRef(initial); initialRef.current = initial;
  const restored = useRef(false);
  const last = useRef<Pos | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A different lesson restores afresh.
  useEffect(() => () => { restored.current = false; last.current = null; }, [lessonId]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!ready || !el || restored.current) return;
    restored.current = true;
    const init = initialRef.current;
    if (!init) return;
    last.current = init;
    const g = geometry(el);
    if (g.tops.length) el.scrollTop = scrollFor(g.tops, g.heights, init);
  }, [ready, scrollerRef, lessonId]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!ready || !el) return;
    const send = (keepalive: boolean) => {
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      const p = last.current;
      if (!p) return;
      void fetch(`/api/lessons/${lessonId}/view`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId: null, offset: 0, seenMessageId: null, mode: modeRef.current, paperPage: p.page, paperOffset: p.offset }),
        ...(keepalive ? { keepalive: true } : {}),
      }).catch(() => {});
    };
    const onScroll = () => {
      if (!restored.current) return;
      const g = geometry(el);
      if (!g.tops.length) return;
      last.current = positionOf(g.tops, g.heights, el.scrollTop);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => send(false), SAVE_DELAY);
    };
    const onHide = () => send(true);
    const onVisibility = () => { if (document.visibilityState === 'hidden') send(true); };
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      send(true);
    };
  }, [ready, lessonId, scrollerRef]);
}
