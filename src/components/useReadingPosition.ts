'use client';

import { useEffect, useRef } from 'react';
import { capturePosition, landOn, scrollTargetFor } from '@/lib/client/position';
import { firstMessageOfStep } from '@/lib/notes/segments';
import type { LessonData } from '@/components/useLesson';

type Mode = 'lesson' | 'notes';
type Pos = { messageId: string; offset: number };

const SAVE_DELAY = 1000;
const RESTORE_GRACE = 500;

const messageEl = (id: string) => document.querySelector(`[data-message-id="${CSS.escape(id)}"]`);

/**
 * Reopens a lesson where the student left off (landOn picks the spot) and saves the position as they read.
 * `topInset` returns the bottom of the sticky header. The window is the scroller.
 */
export function useReadingPosition({ lessonId, data, mode, setMode, topInset }: {
  lessonId: string;
  data: LessonData | null;
  mode: Mode;
  setMode: (m: Mode) => void;
  topInset: () => number;
}) {
  const dataRef = useRef(data); dataRef.current = data;
  const modeRef = useRef(mode); modeRef.current = mode;
  const insetRef = useRef(topInset); insetRef.current = topInset;
  const landedFor = useRef<string | null>(null);
  const ready = useRef(false);
  const restoring = useRef(false);
  const lastPos = useRef<Pos | null>(null);
  const lastMode = useRef<Mode>('lesson');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const grace = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frames = useRef<number[]>([]);

  const save = (keepalive: boolean) => {
    if (!ready.current || dataRef.current?.lesson.id !== lessonId) return;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const d = dataRef.current;
    if (modeRef.current === 'lesson') lastPos.current = capturePosition(document, insetRef.current()) ?? lastPos.current;
    const stored = d?.messages.filter((m) => m.id) ?? [];
    void fetch(`/api/lessons/${lessonId}/view`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messageId: lastPos.current?.messageId ?? null,
        offset: lastPos.current?.offset ?? 0,
        mode: modeRef.current,
        seenMessageId: stored.at(-1)?.id ?? null,
      }),
      ...(keepalive ? { keepalive: true } : {}),
    }).catch(() => {});
  };
  const saveRef = useRef(save); saveRef.current = save;

  // Land once per lesson, when its data first arrives.
  useEffect(() => {
    if (!data || data.lesson.id !== lessonId || landedFor.current === lessonId) return;
    landedFor.current = lessonId;
    ready.current = false;
    restoring.current = true;
    const view = data.view ?? null;
    lastPos.current = view?.messageId ? { messageId: view.messageId, offset: view.offset } : null;
    lastMode.current = view?.mode ?? 'lesson';
    const step = new URLSearchParams(window.location.search).get('step');
    let target = landOn(view, data.messages, step);
    let stepMid: string | null | undefined;
    if (target.kind === 'step') {
      stepMid = firstMessageOfStep(data.messages, target.stepId);
      if (!stepMid) target = landOn(view, data.messages, null); // unknown step: the saved place
    }

    let scroll: (() => void) | null = null;
    if (target.kind === 'step' && stepMid) {
      const mid = stepMid;
      setMode('lesson'); lastMode.current = 'lesson';
      lastPos.current = { messageId: mid, offset: 0 };
      scroll = () => { messageEl(mid)?.scrollIntoView({ block: 'start' }); };
    } else if (target.kind !== 'step') {
      setMode(target.mode); lastMode.current = target.mode;
      if (target.kind === 'message') {
        lastPos.current = { messageId: target.messageId, offset: target.offset };
        if (target.mode === 'lesson') {
          scroll = () => {
            const el = messageEl(target.messageId);
            if (el) window.scrollTo({ top: scrollTargetFor(el, target.offset, insetRef.current(), window.scrollY), behavior: 'instant' as ScrollBehavior });
          };
        }
      }
    }
    if (step) { // reload/back should land on the saved place, not the link
      const u = new URL(window.location.href);
      u.searchParams.delete('step');
      window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
    }
    // Two frames: layout, then Markdown/KaTeX settling.
    frames.current[0] = requestAnimationFrame(() => {
      frames.current[1] = requestAnimationFrame(() => {
        if (landedFor.current !== lessonId) return;
        scroll?.();
        ready.current = true;
        grace.current = setTimeout(() => { restoring.current = false; }, RESTORE_GRACE);
      });
    });
  }, [data, lessonId, setMode]);

  // A mode switch saves at once.
  useEffect(() => {
    if (!ready.current || mode === lastMode.current) return;
    lastMode.current = mode;
    saveRef.current(false);
  }, [mode]);

  useEffect(() => {
    const flush = saveRef.current; // bound to this lesson's id
    const userInput = () => { restoring.current = false; };
    let captureFrame = 0;
    const onScroll = () => {
      if (!ready.current || restoring.current || modeRef.current !== 'lesson') return;
      if (!captureFrame) {
        captureFrame = requestAnimationFrame(() => {
          captureFrame = 0;
          lastPos.current = capturePosition(document, insetRef.current()) ?? lastPos.current;
        });
      }
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => saveRef.current(false), SAVE_DELAY);
    };
    const onHide = () => saveRef.current(true);
    const onVisibility = () => { if (document.visibilityState === 'hidden') saveRef.current(true); };
    window.addEventListener('scroll', onScroll, { passive: true });
    for (const t of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.addEventListener(t, userInput, { passive: true });
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('scroll', onScroll);
      for (const t of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.removeEventListener(t, userInput);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer.current) clearTimeout(timer.current);
      if (grace.current) clearTimeout(grace.current);
      if (captureFrame) cancelAnimationFrame(captureFrame);
      for (const f of frames.current) cancelAnimationFrame(f);
      frames.current = [];
      flush(true); // leaving this lesson inside the app: save under its own id
      ready.current = false; landedFor.current = null; lastPos.current = null; restoring.current = false;
    };
  }, [lessonId]);
}
