'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AddError, AskPath, LessonState } from '@/components/useLesson';

/** How long a choice's errors stay in the bar before it moves on. */
const ERROR_MS = 6000;

/** An error line: the server's message, with the path in front when the message doesn't name it. */
export const errorText = (e: AddError) => (!e.path || e.error.includes(e.path) ? e.error : `${e.path}: ${e.error}`);

/** Not worth offering: the whole disk, the home folder or a folder above it (the server refuses them). */
function homeOrAbove(p: string): boolean {
  const parts = p.split('/').filter(Boolean);
  if (parts.length === 0) return true;
  if (parts[0] === 'Users' || parts[0] === 'home') return parts.length <= 2;
  return parts[0] === 'root' && parts.length === 1;
}

/** The most paths one files POST takes (the route refuses more). */
const MAX_OFFERED = 20;

/**
 * The bar above the composer asking before Lerna gets access to paths: `send` for paths in the reader's
 * held message (Allow / Send without), `denied` for paths Lerna tried to open in its reply (Allow / Not now).
 */
export function AccessBar({ kind, paths, adding, errors, onAllow, onDecline }: {
  kind: 'send' | 'denied';
  paths: string[];
  adding: boolean;
  /** Shown in place of the question once a choice is made. */
  errors: AddError[];
  onAllow: () => void;
  onDecline: () => void;
}) {
  const one = paths.length === 1;
  const question = kind === 'send'
    ? (one ? <>Let Lerna read <code>{paths[0]}</code>?</> : 'Let Lerna read these?')
    : (one ? <>Lerna tried to open <code>{paths[0]}</code>. Allow it?</> : 'Lerna tried to open these. Allow them?');
  return (
    <div className="access-bar" role="group" aria-label="Lerna's access">
      {errors.length > 0 ? (
        <ul className="access-errors" role="alert">{errors.map((e, i) => <li key={i}>{errorText(e)}</li>)}</ul>
      ) : (
        <>
          <p className="access-question">{question}</p>
          {!one && <ul className="access-paths">{paths.map((p) => <li key={p}><code>{p}</code></li>)}</ul>}
          <div className="access-actions">
            <button type="button" className="small" disabled={adding} onClick={onAllow}>{one ? 'Allow' : 'Allow all'}</button>
            <button type="button" className="ghost small" disabled={adding} onClick={onDecline}>{kind === 'send' ? 'Send without' : 'Not now'}</button>
          </div>
        </>
      )}
    </div>
  );
}

/** Messages held behind the bar when the reader left the lesson, by lesson id: the composer opens with them. */
const heldDrafts = new Map<string, string>();

type Held = { token: number; text: string; ask: AskPath[]; phase: 'checking' | 'ask' | 'adding' | 'errors'; errors: AddError[]; resolve: (sent: boolean) => void };

/**
 * Asking before access, for a lesson's composer. `send` replaces the composer's `onSend`: a message with
 * paths Lerna can't read is held while `bar` asks; Allow adds them and Send without skips them, and the
 * message sends either way. Esc, or leaving the lesson, gives the held message back unsent (`draft`
 * reopens it). After a turn whose run was refused paths, `bar` offers them instead.
 */
export function useAccessAsk(lessonId: string, L: LessonState) {
  const { checkPaths, sendTurn, addFiles, deniedPaths, dismissDenied } = L;
  // The composer takes the draft when it mounts, which is once the lesson has loaded (before that the page
  // may render another layout's hook): it is let go only then, not on this hook's own mount.
  const draft = heldDrafts.get(lessonId) ?? '';
  const loaded = !!L.data;
  useEffect(() => { if (loaded) heldDrafts.delete(lessonId); }, [lessonId, loaded]);

  const [held, setHeldState] = useState<Held | null>(null);
  const heldRef = useRef<Held | null>(null);
  const setHeld = (h: Held | null) => { heldRef.current = h; setHeldState(h); };
  const isCurrent = (h: Held) => heldRef.current?.token === h.token;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tokens = useRef(0);

  const finish = useCallback((h: Held) => {
    setHeld(null);
    sendTurn(h.text).then(h.resolve, () => h.resolve(false));
  }, [sendTurn]);

  const send = useCallback((text: string) => new Promise<boolean>((resolve) => {
    const h: Held = { token: ++tokens.current, text, ask: [], phase: 'checking', errors: [], resolve };
    setHeld(h);
    void checkPaths(text).then((ask) => {
      if (!isCurrent(h)) return;
      if (ask.length) setHeld({ ...h, ask, phase: 'ask' });
      else finish(h);
    });
  }), [checkPaths, finish]);

  const allowHeld = async () => {
    const h = heldRef.current;
    if (!h || h.phase !== 'ask') return;
    setHeld({ ...h, phase: 'adding' });
    const errors = await addFiles({ paths: h.ask.map((a) => a.path) }).catch((err: unknown) => [{ path: '', error: err instanceof Error ? err.message : String(err) }]);
    if (!isCurrent(h)) return;
    if (!errors.length) return finish(h);
    setHeld({ ...h, phase: 'errors', errors });
    timer.current = setTimeout(() => { if (isCurrent(h)) finish(h); }, ERROR_MS);
  };

  // Esc while asking gives the message back to the composer unsent.
  const asking = held?.phase === 'ask';
  useEffect(() => {
    if (!asking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const h = heldRef.current;
      if (!h) return;
      e.preventDefault();
      setHeld(null);
      h.resolve(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [asking]);

  // Leaving the lesson keeps a held message unsent, for the composer to reopen with.
  useEffect(() => () => {
    clearTimeout(timer.current);
    const h = heldRef.current;
    if (!h) return;
    heldRef.current = null;
    heldDrafts.set(lessonId, h.text);
    h.resolve(false);
  }, [lessonId]);

  // Paths Lerna was refused: one bar per turn; a new turn (new list) starts it over. At most 20, the most
  // one add takes (what the bar shows is what Allow sends).
  const offered = deniedPaths.filter((p) => !homeOrAbove(p)).slice(0, MAX_OFFERED);
  const [denied, setDenied] = useState<{ for: string[]; adding: boolean; errors: AddError[] } | null>(null);
  const deniedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(deniedTimer.current), [deniedPaths]);
  const deniedState = denied?.for === deniedPaths ? denied : { for: deniedPaths, adding: false, errors: [] };
  const allowDenied = async () => {
    const list = deniedPaths;
    setDenied({ for: list, adding: true, errors: [] });
    const errors = await addFiles({ paths: offered }).catch((err: unknown) => [{ path: '', error: err instanceof Error ? err.message : String(err) }]);
    if (!errors.length) return dismissDenied();
    setDenied({ for: list, adding: false, errors });
    deniedTimer.current = setTimeout(dismissDenied, ERROR_MS);
  };

  let bar: ReactNode = null;
  if (held && held.phase !== 'checking') {
    bar = <AccessBar kind="send" paths={held.ask.map((a) => a.path)} adding={held.phase === 'adding'} errors={held.errors}
      onAllow={() => void allowHeld()} onDecline={() => finish(held)} />;
  } else if (!held && offered.length > 0) {
    bar = <AccessBar kind="denied" paths={offered} adding={deniedState.adding} errors={deniedState.errors}
      onAllow={() => void allowDenied()} onDecline={dismissDenied} />;
  }

  return {
    send,
    /** A message is held: the composer stays disabled. */
    held: !!held,
    status: !held ? undefined : held.phase === 'ask' ? 'Choose above to send · Esc to edit' : 'Sending…',
    bar,
    draft,
  };
}
