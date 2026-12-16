'use client';

import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseFrames } from '@/lib/client/sse';
import { messageBlocks } from '@/lib/run/blocks';
import type { CellRef, CellStatus, CellView, EnvInfo, Install, RunEvent, RunOutput } from '@/lib/run/types';
import { isMessageAnchor, isPaperAnchor, type Message, type SideQuestion, type SideTurn } from '@/lib/types';

/** A run streaming in this tab. `waiting`: queued behind another block of the lesson. */
export type LiveRun = {
  status: 'waiting' | 'preparing' | 'running' | 'done';
  outputs: RunOutput[];
  installs: Install[];
  preparing: string[];
  installFailed: { pkg: string; message: string }[];
  failed?: { message: string; fix?: string };
  /** Packages being installed after a failed attempt; the block runs again once they are in. */
  settingUp: string[];
  /** That failed attempt's output, kept out of sight unless the install fails too. */
  held: RunOutput[];
};

export type RunResult = CellStatus | 'failed';

/** What the hook needs of the lesson to find earlier blocks. */
export type LessonCode = { messages: Message[]; sideQuestions: SideQuestion[]; sideTurns: Record<string, SideTurn[]> };

export type CodeRuns = {
  cell(messageId: string, index: number): CellView | undefined;
  live(messageId: string, index: number): LiveRun | undefined;
  run(ref: CellRef, code: string): Promise<RunResult>;
  /** Resolve to a short failure message when the server refused, else null. */
  stop(): Promise<string | null>;
  restart(): Promise<string | null>;
  edit(ref: CellRef, code: string | null): Promise<void>;
  runEarlier(ref: CellRef): Promise<void>;
  /** Packages being installed for the lesson (shown once, under `first`). */
  preparing: string[];
  /** The lesson's first Python block, if any. */
  first: { messageId: string; index: number } | null;
};

/** Provided by the lesson page so memoized Markdown never re-renders for run state. */
export const CodeRunsContext = createContext<CodeRuns | null>(null);

const key = (messageId: string, index: number) => `${messageId}#${index}`;
type Patch = Partial<Pick<CellView, 'editedCode' | 'lastCode' | 'output' | 'status' | 'durationMs' | 'installs' | 'ranAt'>> & { ref: CellRef };

/** Every Python block of the lesson's teacher messages, in message order then block order. */
function lessonBlocks(messages: Message[]) {
  return messages.filter((m) => m.role === 'teacher')
    .flatMap((m) => messageBlocks(m.content).map((b) => ({ messageId: m.id, index: b.index, code: b.code })));
}

/**
 * Run state for one lesson: stored cells (with this tab's changes on top), runs streaming here, and
 * the lesson's "preparing" packages. Runs post to the run route and read its SSE.
 */
export function useCodeRuns(lessonId: string, cells: CellView[], lesson: LessonCode | null): CodeRuns {
  // This tab's changes since load: authoritative over the lesson GET for the fields they set.
  const [patches, setPatches] = useState<Record<string, Patch>>({});
  const [lives, setLives] = useState<Record<string, LiveRun & { seq: number }>>({});
  const [envPreparing, setEnvPreparing] = useState<string[]>([]);
  const [pollTick, setPollTick] = useState(0);
  const seq = useRef(0);
  /** The newest run of each block: an older stream's late `done` must not overwrite it. */
  const newest = useRef<Record<string, number>>({});
  // Unmounting aborts this page's streams and polls and ends runEarlier; server-side runs carry on.
  const abort = useRef(new AbortController());
  const disposed = useRef(false);
  useEffect(() => {
    disposed.current = false;
    if (abort.current.signal.aborted) abort.current = new AbortController(); // Strict Mode remount
    return () => { disposed.current = true; abort.current.abort(); };
  }, []);

  const base = useMemo(() => new Map(cells.map((c) => [key(c.messageId, c.index), c])), [cells]);
  const cell = useCallback((messageId: string, index: number): CellView | undefined => {
    const k = key(messageId, index);
    const b = base.get(k);
    const p = patches[k];
    if (!p) return b;
    const { ref, ...fields } = p;
    const start: CellView = b ?? {
      lessonId, kind: ref.kind, messageId, index, originalHash: '', editedCode: null, lastCode: null, output: null,
      status: null, durationMs: null, installs: null, ranAt: null, reported: false, currentHash: null,
    };
    return { ...start, ...fields };
  }, [base, patches, lessonId]);

  const patch = (ref: CellRef, p: Omit<Patch, 'ref'>) =>
    setPatches((all) => { const k = key(ref.messageId, ref.index); return { ...all, [k]: { ...all[k], ...p, ref } }; });

  const latest = useRef({ cell, lesson, cells, lives });
  latest.current = { cell, lesson, cells, lives };

  const run = useCallback(async (ref: CellRef, code: string): Promise<RunResult> => {
    const k = key(ref.messageId, ref.index);
    const mySeq = ++seq.current;
    newest.current[k] = mySeq;
    const signal = abort.current.signal;
    const update = (f: (l: LiveRun) => LiveRun) =>
      setLives((all) => (all[k]?.seq === mySeq ? { ...all, [k]: { ...f(all[k]), seq: mySeq } } : all));
    setLives((all) => {
      const busy = Object.entries(all).some(([kk, l]) => kk !== k && l.status !== 'done');
      return { ...all, [k]: { status: busy ? 'waiting' : 'running', outputs: [], installs: [], preparing: [], installFailed: [], settingUp: [], held: [], seq: mySeq } };
    });
    // The lesson's next waiting run (in Run order) is the one the server starts now.
    const finishLive = (keep: (l: LiveRun) => LiveRun | null) => setLives((all) => {
      const cur = all[k];
      if (cur?.seq !== mySeq) return all;
      const next = { ...all };
      const kept = keep(cur);
      if (kept) next[k] = { ...kept, seq: mySeq }; else delete next[k];
      const waiting = Object.entries(next).filter(([, l]) => l.status === 'waiting').sort((a, b) => a[1].seq - b[1].seq)[0];
      if (waiting && !Object.values(next).some((l) => l.status === 'running' || l.status === 'preparing')) {
        next[waiting[0]] = { ...waiting[1], status: 'running' };
      }
      return next;
    });
    const fail = (message: string, fix?: string): RunResult => {
      if (signal.aborted) return 'failed';
      finishLive((l) => ({ ...l, status: 'done', preparing: [], failed: { message, ...(fix ? { fix } : {}) } }));
      setPollTick((t) => t + 1);
      return 'failed';
    };

    let res: Response;
    try {
      res = await fetch(`/api/lessons/${lessonId}/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...ref, code }), signal,
      });
    } catch (err) {
      return fail(String(err));
    }
    if (!res.ok || !res.body) {
      const b = await res.json().catch(() => null);
      return fail(b?.error ?? (res.statusText || `failed (${res.status})`));
    }

    let outputs: RunOutput[] = [];
    let result: RunResult | null = null;
    const onEvent = (_name: string, data: unknown) => {
      if (result) return;
      const e = data as RunEvent;
      // toSSE's own failure frame (the run threw) shares the name 'error' with a Python error output.
      const streamFail = data as { type: string; ename?: string; message?: string };
      if (streamFail.type === 'error' && streamFail.ename === undefined) { result = fail(String(streamFail.message ?? 'The run failed')); return; }
      switch (e.type) {
        case 'queued': update((l) => ({ ...l, status: 'waiting' })); break;
        case 'preparing':
          // After a failed attempt: hide its traceback while the missing package installs.
          if (e.afterError) update((l) => ({ ...l, status: 'preparing', settingUp: e.pkgs, held: l.outputs, outputs: [] }));
          else update((l) => ({ ...l, status: 'preparing', preparing: [...new Set([...l.preparing, ...e.pkgs])] }));
          setPollTick((t) => t + 1);
          break;
        case 'installed':
          update((l) => ({
            ...l,
            preparing: l.preparing.filter((p) => p !== e.pkg),
            installs: [...l.installs, { pkg: e.pkg, version: e.version, at: Date.now(), reason: 'import' }],
          }));
          break;
        case 'install_failed':
          // The original traceback comes back with the install error.
          update((l) => ({
            ...l, preparing: l.preparing.filter((p) => p !== e.pkg), installFailed: [...l.installFailed, { pkg: e.pkg, message: e.message }],
            settingUp: [], outputs: l.held.length ? l.held : l.outputs, held: [],
          }));
          break;
        case 'retry':
          outputs = [];
          update((l) => ({ ...l, status: 'running', preparing: [], outputs: [], settingUp: [], held: [] }));
          break;
        case 'done':
          result = e.status;
          // An install failed: keep this run's output (the traceback) beside the install error.
          finishLive((l) => (l.installFailed.length ? { ...l, status: 'done', preparing: [], settingUp: [] } : null));
          if (newest.current[k] === mySeq) patch(ref, { output: outputs, status: e.status, durationMs: e.durationMs, installs: e.installs, lastCode: code, ranAt: Date.now() });
          setPollTick((t) => t + 1);
          break;
        case 'failed':
          result = fail(e.message, e.fix);
          break;
        case 'stdout': case 'stderr': case 'image': case 'value': case 'error': case 'truncated': {
          outputs = [...outputs, e];
          const o = outputs;
          update((l) => ({ ...l, status: 'running', preparing: [], outputs: o }));
          break;
        }
      }
    };
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf = parseFrames(buf + dec.decode(value, { stream: true }), onEvent);
      }
      parseFrames(buf + dec.decode() + '\n\n', onEvent);
    } catch (err) {
      if (!result) return fail(String(err));
    }
    return result ?? fail('The run ended unexpectedly');
  }, [lessonId]);

  const post = useCallback(async (what: 'stop' | 'restart'): Promise<string | null> => {
    try {
      const res = await fetch(`/api/lessons/${lessonId}/run/${what}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      if (res.ok) return null;
      const b = await res.json().catch(() => null);
      return String(b?.error ?? (res.statusText || res.status));
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, [lessonId]);
  /** Stops the lesson's run. A cell stored as running with no stream here (another tab, a reload) shows as stopped. */
  const stop = useCallback(async () => {
    const failed = await post('stop');
    const { cells: stored, lives: streaming } = latest.current;
    for (const c of stored) {
      const k = key(c.messageId, c.index);
      if (!streaming[k] && latest.current.cell(c.messageId, c.index)?.status === 'running') {
        patch({ kind: c.kind, messageId: c.messageId, index: c.index }, { status: 'interrupted' });
      }
    }
    return failed && `Couldn't stop: ${failed}`;
  }, [post]);
  const restart = useCallback(async () => {
    const failed = await post('restart');
    return failed && `Couldn't restart: ${failed}`;
  }, [post]);

  const edit = useCallback(async (ref: CellRef, code: string | null) => {
    const before = latest.current.cell(ref.messageId, ref.index)?.editedCode ?? null;
    patch(ref, { editedCode: code });
    try {
      const res = await fetch(`/api/lessons/${lessonId}/cells`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...ref, code }),
      });
      const b = await res.json().catch(() => null);
      if (!res.ok) throw new Error(b?.error ?? res.statusText);
      // The server stores null when the code equals the original.
      patch(ref, { editedCode: b?.cell?.editedCode ?? null });
    } catch {
      patch(ref, { editedCode: before });
    }
  }, [lessonId]);

  const runEarlier = useCallback(async (ref: CellRef) => {
    const { lesson: l, cell: c } = latest.current;
    if (!l) return;
    const pos = new Map(l.messages.map((m, i) => [m.id, i]));
    let earlier: (b: { messageId: string; index: number }) => boolean;
    if (ref.kind === 'lesson') {
      const at = pos.get(ref.messageId) ?? -1;
      earlier = (b) => pos.get(b.messageId)! < at || (b.messageId === ref.messageId && b.index < ref.index);
    } else {
      // A side answer: the lesson up to and including the message its question is anchored in.
      const sid = Object.entries(l.sideTurns).find(([, ts]) => ts.some((t) => t.id === ref.messageId))?.[0];
      const sa = l.sideQuestions.find((q) => q.id === sid)?.anchor;
      const anchor = sa && isMessageAnchor(sa) ? sa.messageId : undefined;
      const at = anchor ? pos.get(anchor) ?? -1 : -1;
      earlier = (b) => pos.get(b.messageId)! <= at;
    }
    for (const b of lessonBlocks(l.messages).filter(earlier)) {
      if (disposed.current) return;
      const code = c(b.messageId, b.index)?.editedCode ?? b.code;
      const r = await run({ kind: 'lesson', messageId: b.messageId, index: b.index }, code);
      if (r !== 'ok') return;
    }
  }, [run]);

  // "Preparing …": poll the environment on load, after each teacher turn and after runs, while it is installing.
  const lastTeacher = [...(lesson?.messages ?? [])].reverse().find((m) => m.role === 'teacher')?.id ?? null;
  useEffect(() => { setPollTick((t) => t + 1); }, [lastTeacher]);
  useEffect(() => {
    if (!pollTick) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const res = await fetch(`/api/lessons/${lessonId}/env`, { cache: 'no-store', signal: abort.current.signal });
        const b = res.ok ? ((await res.json()) as { env: EnvInfo | null }) : null;
        if (cancelled) return;
        const p = b?.env?.preparing ?? [];
        setEnvPreparing((cur) => (cur.join() === p.join() ? cur : p));
        if (p.length) timer = setTimeout(poll, 2000);
      } catch { /* the next trigger polls again */ }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pollTick, lessonId]);

  const preparing = useMemo(() => {
    const s = new Set(envPreparing);
    for (const l of Object.values(lives)) if (l.status === 'preparing') for (const p of l.preparing) s.add(p);
    return [...s];
  }, [envPreparing, lives]);

  const first = useMemo(() => {
    for (const m of lesson?.messages ?? []) {
      if (m.role === 'teacher' && messageBlocks(m.content).length) return { messageId: m.id, index: 0 };
    }
    return null;
  }, [lesson?.messages]);

  const live = useCallback((messageId: string, index: number) => lives[key(messageId, index)], [lives]);

  return useMemo(() => ({ cell, live, run, stop, restart, edit, runEarlier, preparing, first }),
    [cell, live, run, stop, restart, edit, runEarlier, preparing, first]);
}
