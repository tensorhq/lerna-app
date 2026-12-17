'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createLatest } from '@/lib/client/latest';
import { postSSE, type StreamError } from '@/lib/client/sse';
import { moveLessonToBook, withMovedLesson } from '@/lib/client/move';
import type { CellView } from '@/lib/run/types';
import type { Anchor, Book, Folder, Lesson, LessonFile, LessonView, Message, OutlineStep, Paper, PinState, Repo, SideQuestion, SideTurn } from '@/lib/types';

export type LessonData = {
  lesson: Lesson;
  /** The book this lesson is a chapter of. */
  book: Book | null;
  /** The paper a paper lesson reads; null for a topic lesson. */
  paper: Paper | null;
  /** The repo a repo lesson reads (this lesson's subpath and ref); `available` false: cloned on the other machine. */
  repo?: (Repo & { available: boolean }) | null;
  busy: boolean;
  /** The lesson's code folders. */
  folders: Folder[];
  /** Files the reader added to the lesson. */
  files: LessonFile[];
  messages: Message[];
  sideQuestions: SideQuestion[];
  sideTurns: Record<string, SideTurn[]>;
  /** Stored code cells (runs and edits) of the lesson's Python blocks. */
  cells: CellView[];
  /** Where the student left off; null before the first save. */
  view?: LessonView | null;
};

/** A side answer or follow-up streaming in this tab. `userText` is the pending follow-up, if any. */
export type SideStream = { text: string; userText?: string };

/** A dropped file, its bytes base64. */
export type FileUpload = { name: string; data: string };
/** One file or path the server couldn't add, and why. */
export type AddError = { path: string; error: string };
/** A path in a message that Lerna can't read yet. */
export type AskPath = { path: string; kind: 'file' | 'folder' };

const json = { 'Content-Type': 'application/json' };

/** How long a message waits on the path check before it sends without asking. */
const CHECK_TIMEOUT_MS = 25_000;

export function useLesson(id: string) {
  const [data, setData] = useState<LessonData | null>(null);
  const [notFound, setNotFound] = useState(false);
  /** Student text sent this tab and the teacher reply streaming back; null when not streaming here. */
  const [turn, setTurn] = useState<{ userText: string; text: string } | null>(null);
  const [sideStreams, setSideStreams] = useState<Record<string, SideStream>>({});
  const [error, setError] = useState<StreamError | null>(null);
  /** Paths Lerna tried to open and was refused in this tab's last turn. */
  const [deniedPaths, setDeniedPaths] = useState<string[]>([]);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true; // re-armed on Strict Mode's simulated remount
    return () => { alive.current = false; };
  }, []);

  /** Loads the lesson; null means 404. Responses superseded by a later load or edit are never returned. */
  const latest = useMemo(() => createLatest(async (): Promise<LessonData | null> => {
    const res = await fetch(`/api/lessons/${id}`, { cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(res.statusText);
    return (await res.json()) as LessonData;
  }), [id]);

  /**
   * Refetch the lesson. `also` always runs, in the same tick as the swap to current data, so a local
   * stream can be cleared without a frame where it and the stored message both show (or neither).
   */
  const refresh = useCallback(async (also?: () => void) => {
    try {
      const next = await latest.fetch();
      if (!alive.current) return;
      if (next === null) setNotFound(true);
      else setData(next);
    } catch (err) {
      if (alive.current) setError({ error: 'failed', message: String(err) });
    } finally {
      if (alive.current) also?.();
    }
  }, [latest]);
  /** Local optimistic change: an in-flight refetch must not undo it, so it loads again instead. */
  const optimistic = (f: (d: LessonData) => LessonData) => {
    latest.invalidate();
    setData((d) => d && f(d));
  };

  useEffect(() => { void refresh(); }, [refresh]);


  // Poll while the server is working on something this tab isn't streaming: a lesson run started
  // elsewhere (home page, reload mid-turn) or side answers in flight after a reload.
  const needsPoll = !!data && (
    (data.busy && !turn) ||
    data.sideQuestions.some((q) => q.status === 'answering' && !(q.id in sideStreams))
  );
  useEffect(() => {
    if (!needsPoll) return;
    const t = setTimeout(() => { void refresh(); }, 1000);
    return () => clearTimeout(t);
  }, [needsPoll, data, refresh]);

  /** Runs a lesson turn. `userText` is shown as the pending student message ('' for a retry: it is already stored). */
  const runTurn = useCallback(async (body: object, userText: string): Promise<boolean> => {
    setTurn({ userText, text: '' });
    setDeniedPaths([]);
    let ok = false;
    let denied: string[] = [];
    await postSSE(`/api/lessons/${id}/turn`, body, {
      onText: (d) => setTurn((t) => (t ? { ...t, text: t.text + d } : t)),
      onDone: (_text, done) => { ok = true; denied = done.denied; },
      onError: (e) => {
        if (e.error === 'busy') setData((d) => (d ? { ...d, busy: true } : d));
        else setError(e);
      },
    });
    await refresh(() => { setTurn(null); if (denied.length) setDeniedPaths(denied); });
    return ok;
  }, [id, refresh]);

  /** Sends a lesson turn; resolves false if it failed (the caller can give the text back). */
  const sendTurn = useCallback((text: string) => runTurn({ text }, text), [runTurn]);
  /** Resends the last student message that got no reply (a failed start or turn). */
  const retryTurn = useCallback(() => runTurn({ retry: true }, ''), [runTurn]);

  const clearSideStream = (sid: string) =>
    setSideStreams((s) => { const n = { ...s }; delete n[sid]; return n; });

  /** Ask a side question. Resolves with its id as soon as the server has created it. */
  const ask = useCallback((anchor: Anchor, question: string): Promise<string | null> => {
    return new Promise((resolve) => {
      let sid: string | null = null;
      void postSSE(`/api/lessons/${id}/side`, { anchor, question }, {
        onMeta: (m) => {
          sid = m.sideQuestionId;
          const sq: SideQuestion = {
            id: sid, lessonId: id, anchor, question, state: 'open', status: 'answering',
            claudeSessionId: null, gist: null, delivery: 'none', createdAt: Date.now(), stepId: null,
          };
          setSideStreams((s) => ({ ...s, [sid!]: { text: '' } }));
          optimistic((d) => ({
            ...d,
            sideQuestions: [...d.sideQuestions, sq],
            sideTurns: { ...d.sideTurns, [sid!]: [{ id: `local-${sid}`, sideQuestionId: sid!, seq: 0, role: 'user', content: question, changedFiles: null }] },
          }));
          resolve(sid);
        },
        onText: (delta) => { if (sid) setSideStreams((s) => ({ ...s, [sid!]: { text: (s[sid!]?.text ?? '') + delta } })); },
        onError: (e) => { setError(e); resolve(sid); },
      }).then(() => refresh(() => { if (sid) clearSideStream(sid); }));
    });
  }, [id, refresh]);

  const followUp = useCallback(async (sid: string, text: string) => {
    setSideStreams((s) => ({ ...s, [sid]: { text: '', userText: text } }));
    optimistic((d) => ({
      ...d,
      sideQuestions: d.sideQuestions.map((q) => (q.id === sid ? { ...q, status: 'answering' } : q)),
    }));
    await postSSE(`/api/side/${sid}/followup`, { text }, {
      onText: (delta) => setSideStreams((s) => ({ ...s, [sid]: { ...s[sid], text: (s[sid]?.text ?? '') + delta } })),
      onError: (e) => setError(e.error === 'busy' ? { error: 'failed', message: 'busy' } : e),
    });
    await refresh(() => clearSideStream(sid));
  }, [refresh]);

  const setPinState = useCallback(async (sid: string, state: PinState) => {
    let prev: PinState | undefined;
    optimistic((d) => ({
      ...d,
      sideQuestions: d.sideQuestions.map((q) => {
        if (q.id !== sid) return q;
        prev = q.state;
        return { ...q, state };
      }),
    }));
    try {
      const res = await fetch(`/api/side/${sid}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state }),
      });
      if (!res.ok) throw new Error(res.statusText);
    } catch (err) {
      setData((d) => d && ({
        ...d, sideQuestions: d.sideQuestions.map((q) => (q.id === sid && prev ? { ...q, state: prev } : q)),
      }));
      setError({ error: 'failed', message: String(err) });
    }
  }, []);

  const saveOutline = useCallback(async (outline: OutlineStep[], currentStep: number) => {
    optimistic((d) => ({ ...d, lesson: { ...d.lesson, outline, currentStep } }));
    try {
      const res = await fetch(`/api/lessons/${id}/outline`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ outline, currentStep }),
      });
      if (!res.ok) throw new Error(await res.text());
    } catch (err) {
      setError({ error: 'failed', message: String(err) });
    }
    await refresh();
  }, [id, refresh]);

  /**
   * Files the lesson under another book. The header shows the new book as soon as the server confirms
   * (an in-flight reload can't bring the old one back); throws on failure so the menu can say why.
   */
  const moveToBook = useCallback(async (book: Book) => {
    const moved = await moveLessonToBook(id, book.id);
    if (!alive.current) return;
    latest.invalidate();
    setData((d) => d && withMovedLesson(d, moved, book));
  }, [id, latest]);

  /** Sets the lesson's code folders; throws with the server's message (a bad path, a turn running). */
  const saveFolders = useCallback(async (folders: Folder[]) => {
    const res = await fetch(`/api/lessons/${id}/folders`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folders }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error ?? (res.statusText || `failed (${res.status})`));
    latest.invalidate();
    if (alive.current) setData((d) => d && { ...d, folders: body.folders as Folder[] });
  }, [id, latest]);

  /**
   * Adds files to the lesson: dropped uploads, or paths the reader allowed (a folder path attaches it).
   * Resolves with what couldn't be added; throws with the server's message when nothing could be done.
   */
  const addFiles = useCallback(async (input: { uploads?: FileUpload[]; paths?: string[] }): Promise<AddError[]> => {
    const res = await fetch(`/api/lessons/${id}/files`, { method: 'POST', headers: json, body: JSON.stringify(input) });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error ?? (res.statusText || `failed (${res.status})`));
    latest.invalidate();
    if (alive.current) setData((d) => d && { ...d, files: body.files as LessonFile[], folders: body.folders as Folder[] });
    return (body.errors ?? []) as AddError[];
  }, [id, latest]);

  /** Deletes the lesson's copy of a file; throws with the server's message. */
  const removeFile = useCallback(async (name: string) => {
    // The request guard wants JSON on every mutating request, DELETE included.
    const res = await fetch(`/api/lessons/${id}/files?name=${encodeURIComponent(name)}`, { method: 'DELETE', headers: json, body: '{}' });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error ?? (res.statusText || `failed (${res.status})`));
    latest.invalidate();
    if (alive.current) setData((d) => d && { ...d, files: body.files as LessonFile[] });
  }, [id, latest]);

  /** Paths in `text` Lerna can't read yet; none when the check fails (the message just sends). */
  const checkPaths = useCallback(async (text: string): Promise<AskPath[]> => {
    try {
      // Over SSH the check runs one ssh command; a server that hangs mustn't hold the message: on timeout
      // nothing is asked and the message sends.
      const res = await fetch(`/api/lessons/${id}/files/check`, {
        method: 'POST', headers: json, body: JSON.stringify({ text }), signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      if (!res.ok) return [];
      const body = await res.json();
      return Array.isArray(body?.ask) ? (body.ask as AskPath[]) : [];
    } catch {
      return [];
    }
  }, [id]);

  return {
    data, notFound, turn, sideStreams, error, moveToBook, saveFolders,
    addFiles, removeFile, checkPaths, deniedPaths, dismissDenied: useCallback(() => setDeniedPaths([]), []),
    dismissError: () => setError(null),
    sendTurn, retryTurn, ask, followUp, setPinState, saveOutline, refresh,
  };
}

export type LessonState = ReturnType<typeof useLesson>;
