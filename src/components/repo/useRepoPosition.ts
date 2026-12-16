'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { lineAtY } from '@/lib/anchor/mdBlocks';

type Pos = { path: string; line: number };
type Mode = 'lesson' | 'notes';

const SAVE_DELAY = 1000;

/**
 * The source line at the top of the scroller's view: in the numbered lines (they wrap, so found by their offsets),
 * or in a Markdown file shown formatted (the first line of the block there).
 */
export function topLine(scroller: HTMLElement, lines: HTMLElement): number {
  if (lines.hasAttribute('data-md-text')) return lineAtY(lines, scroller.getBoundingClientRect().top) ?? 1;
  const y = scroller.getBoundingClientRect().top - lines.getBoundingClientRect().top;
  const rows = lines.children;
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((rows[mid] as HTMLElement).offsetTop <= y) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

/**
 * Saves the open file and the line at the top of the view as the reader goes: at most once a second, and on
 * pagehide / tab hide / unmount (keepalive). `path` is the open file and `line` the line it opened at;
 * `stored` is what the lesson view already holds (not saved again unless the mode changed).
 */
export function useRepoPosition({ lessonId, scrollerRef, path, line, stored, mode }: {
  lessonId: string;
  scrollerRef: RefObject<HTMLElement | null>;
  path: string | null;
  line: number | null;
  stored: (Pos & { mode: Mode }) | null;
  mode: Mode;
}) {
  const modeRef = useRef(mode); modeRef.current = mode;
  const last = useRef<Pos | null>(stored && { path: stored.path, line: stored.line });
  const sent = useRef<string>(stored ? `${stored.path}:${stored.line}:${stored.mode}` : '');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendRef = useRef<(keepalive: boolean) => void>(() => {});

  sendRef.current = (keepalive: boolean) => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const p = last.current;
    const key = p && `${p.path}:${p.line}:${modeRef.current}`;
    if (!p || key === sent.current) return;
    sent.current = key!;
    void fetch(`/api/lessons/${lessonId}/view`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: null, offset: 0, seenMessageId: null, mode: modeRef.current, repoPath: p.path, repoLine: p.line }),
      ...(keepalive ? { keepalive: true } : {}),
    }).catch(() => {});
  };
  const schedule = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => sendRef.current(false), SAVE_DELAY);
  };

  // Another file opened.
  useEffect(() => {
    if (!path || last.current?.path === path) return;
    last.current = { path, line: line ?? 1 };
    schedule();
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onScroll = () => {
      const p = last.current;
      const lines = el.querySelector<HTMLElement>('[data-code-text], [data-md-text]');
      if (!p || !lines || lines.dataset.path !== p.path) return;
      const n = topLine(el, lines);
      if (n === p.line) return;
      last.current = { path: p.path, line: n };
      schedule();
    };
    const onHide = () => sendRef.current(true);
    const onVisibility = () => { if (document.visibilityState === 'hidden') sendRef.current(true); };
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      sendRef.current(true);
    };
  }, [lessonId, scrollerRef]); // eslint-disable-line react-hooks/exhaustive-deps
}
