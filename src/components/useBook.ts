'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createLatest } from '@/lib/client/latest';
import type { NotesSection } from '@/lib/notes/sections';
import type { Book } from '@/lib/types';

export type Chapter = {
  lessonId: string;
  title: string;
  sections: NotesSection[];
  questions: Record<string, string>;
  numbers: Record<string, number>;
  extras: { keyIdeas: string; review: string; updatedAt: number } | null;
  paper?: { citation: string; url: string; glance: string | null } | null;
  repo?: { citation: string; url: string; glance: string | null } | null;
  extrasStale: boolean;
  extrasUpdating: boolean;
};
export type BookData = { book: Book; chapters: Chapter[] };

/**
 * How long until the next book poll, or null for none: 2 s while any notes or end matter are being
 * written, 10 s while some are only stale, 5 s after a failed load.
 */
export function bookPollDelay(chapters: Chapter[] | null, failed: boolean): number | null {
  const cs = chapters ?? [];
  if (cs.some((c) => c.extrasUpdating || c.sections.some((s) => s.updating))) return 2000;
  if (cs.some((c) => c.sections.some((s) => s.stale) || (c.extrasStale && c.sections.some((s) => s.body !== null)))) return 10_000;
  if (failed) return 5000;
  return null;
}

/** The book and its chapters, polled on `bookPollDelay`. `notFound` once the server says 404. */
export function useBook(bid: string) {
  const [data, setData] = useState<BookData | null>(null);
  const [failed, setFailed] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [loads, setLoads] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const latest = useMemo(() => createLatest(async (): Promise<BookData | null> => {
    const res = await fetch(`/api/books/${bid}/chapters`, { cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(res.statusText);
    return (await res.json()) as BookData;
  }), [bid]);

  const refresh = useCallback(async () => {
    try {
      const next = await latest.fetch();
      if (!alive.current) return;
      if (next === null) setNotFound(true);
      else setData(next);
      setFailed(false);
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setLoads((n) => n + 1);
    }
  }, [latest]);

  useEffect(() => { void refresh(); }, [refresh]);

  const delay = notFound ? null : bookPollDelay(data?.chapters ?? null, failed);
  useEffect(() => {
    if (delay === null) return;
    const t = setTimeout(() => { void refresh(); }, delay);
    return () => clearTimeout(t);
  }, [delay, loads, refresh]);

  /** Shows a new chapter order at once (an optimistic local edit); `refresh` brings the server's. */
  const reorder = useCallback((lessonIds: string[]) => {
    latest.invalidate();
    setData((d) => {
      if (!d) return d;
      const by = new Map(d.chapters.map((c) => [c.lessonId, c]));
      return { ...d, chapters: lessonIds.map((id) => by.get(id)!).filter(Boolean) };
    });
  }, [latest]);

  return { data, failed, notFound, refresh, reorder };
}
