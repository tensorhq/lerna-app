'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createLatest } from '@/lib/client/latest';
import type { NotesSection } from '@/lib/notes/sections';

/** A paper or repo chapter's citation and glance (null for a topic lesson). */
export type NotesPaper = { citation: string; url: string; glance: string | null; updating: boolean };
export type NotesData = { sections: NotesSection[]; questions: Record<string, string>; paper?: NotesPaper | null; repo?: NotesPaper | null };

/**
 * How long until the next notes poll, or null for none: 2 s while the lesson is busy or a section is
 * updating; 10 s while sections are only stale (a step about to be queued after the service's
 * debounce, or one whose run keeps failing); 5 s after a failed load, to recover on its own.
 */
export function pollDelay(lessonBusy: boolean, sections: NotesSection[] | null, failed: boolean): number | null {
  if (lessonBusy || sections?.some((s) => s.updating)) return 2000;
  if (sections?.some((s) => s.stale)) return 10_000;
  if (failed) return 5000;
  return null;
}

/**
 * The lesson's notes, loaded while `active`. Reloads when `changeKey` changes (a new message, a plan
 * edit) and polls on `pollDelay`. Every load, failed or not, schedules the next poll.
 */
export function useNotes(id: string, active: boolean, lessonBusy: boolean, changeKey: string) {
  const [data, setData] = useState<NotesData | null>(null);
  const [failed, setFailed] = useState(false);
  /** Bumped when a load settles, so the poll timer is re-armed after failures too. */
  const [loads, setLoads] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const latest = useMemo(() => createLatest(async (): Promise<NotesData> => {
    const res = await fetch(`/api/lessons/${id}/notes`, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.statusText);
    return (await res.json()) as NotesData;
  }), [id]);

  const refresh = useCallback(async () => {
    try {
      const next = await latest.fetch();
      if (alive.current) { setData(next); setFailed(false); }
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setLoads((n) => n + 1);
    }
  }, [latest]);

  useEffect(() => { if (active) void refresh(); }, [active, changeKey, refresh]);

  // A paper chapter's glance being written polls like an updating section.
  const delay = pollDelay(lessonBusy || !!(data?.paper?.updating || data?.repo?.updating), data?.sections ?? null, failed);
  useEffect(() => {
    if (!active || delay === null) return;
    const t = setTimeout(() => { void refresh(); }, delay);
    return () => clearTimeout(t);
  }, [active, delay, loads, refresh]);

  return { notes: data, failed, retry: refresh };
}
