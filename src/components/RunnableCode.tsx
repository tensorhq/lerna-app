'use client';

import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Markdown } from '@/components/Markdown';
import { InstallNotice, RunOutputView } from '@/components/RunOutput';
import { CodeRunsContext, type CodeRuns } from '@/components/useCodeRuns';
import type { CellRef } from '@/lib/run/types';

export type RunTarget = { kind: CellRef['kind']; messageId: string };

/** A Python fence around `code` that its own backticks cannot close. */
function fence(code: string): string {
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((m) => m.length));
  const f = '`'.repeat(longest + 1);
  return `${f}python\n${code}\n${f}`;
}

/**
 * One Python block of a finished message. Lerna's original <pre> stays in the DOM (hidden while
 * an edit shows) so anchor offsets never move; everything else sits in [data-anchor-skip].
 */
export function RunnableCode({ run, index, original, children }: { run: RunTarget; index: number; original: string; children: ReactNode }) {
  const runs = useContext(CodeRunsContext);
  if (!runs) return <div className="runnable"><pre>{children}</pre></div>;
  return <Runnable runs={runs} run={run} index={index} original={original}>{children}</Runnable>;
}

function Runnable({ runs, run, index, original, children }: { runs: CodeRuns; run: RunTarget; index: number; original: string; children: ReactNode }) {
  const ref = useMemo<CellRef>(() => ({ kind: run.kind, messageId: run.messageId, index }), [run.kind, run.messageId, index]);
  const cell = runs.cell(run.messageId, index);
  const live = runs.live(run.messageId, index);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [menu, setMenu] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  const edited = cell?.editedCode ?? null;
  const code = edited ?? original;
  const streaming = !!live && live.status !== 'done';
  const running = streaming || (!live && cell?.status === 'running');
  const originalChanged = !!cell && cell.currentHash !== null && cell.originalHash !== '' && cell.originalHash !== cell.currentHash;
  const isFirst = runs.first ? runs.first.messageId === run.messageId && runs.first.index === index : live?.status === 'preparing';

  const more = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => { if (!more.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menu]);

  useEffect(() => {
    if (!editing || !area.current) return;
    area.current.focus();
    area.current.setSelectionRange(area.current.value.length, area.current.value.length);
  }, [editing]);

  // Set synchronously, so a blur from Esc (the textarea unmounting) can't save after a cancel.
  const open = useRef(false);
  const startEdit = () => { open.current = true; setDraft(code); setEditing(true); };
  /** Leaves the editor, saving a change; returns the code to run. */
  const save = (): string => {
    if (!open.current) return code;
    open.current = false;
    setEditing(false);
    if (draft !== code) void runs.edit(ref, draft === original ? null : draft);
    return draft;
  };
  const [ctlError, setCtlError] = useState<string | null>(null);
  const control = async (p: Promise<string | null | void>) => { setCtlError((await p) || null); };
  const doRun = () => { setMenu(false); void runs.run(ref, save()); };
  const cancel = () => { open.current = false; setEditing(false); };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); doRun(); }
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
    else if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const t = e.currentTarget;
      const { selectionStart: a, selectionEnd: b } = t;
      const next = draft.slice(0, a) + '    ' + draft.slice(b);
      setDraft(next);
      requestAnimationFrame(() => t.setSelectionRange(a + 4, a + 4));
    }
  };

  // While streaming here, the live run's output; after a failed start, only that message.
  const outputs = streaming ? live.outputs : live?.failed ? [] : (cell?.output ?? []);
  const installs = streaming ? live.installs : live?.failed ? [] : (cell?.installs ?? []);
  const status = streaming || live?.failed ? null : cell?.status;
  // Keep buttons from taking focus, so pressing one doesn't blur (and save) the editor first.
  const keep = (e: React.MouseEvent) => e.preventDefault();

  return (
    <div className="runnable">
      <pre hidden={editing || edited !== null}>{children}</pre>
      <div
        data-anchor-skip=""
        className="run-ui"
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setMenu(false); }}
        onKeyUp={(e) => e.stopPropagation()}
      >
        {editing ? (
          <textarea
            ref={area}
            className="run-editor"
            value={draft}
            rows={Math.max(1, draft.split('\n').length)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label="Edit code (Shift+Enter to run, Esc to cancel)"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
            onBlur={() => save()}
          />
        ) : edited !== null && (
          <div className="run-edited"><Markdown text={fence(edited)} /></div>
        )}

        <div className="run-bar">
          <button type="button" className="run-btn" onMouseDown={keep} onClick={doRun} title="Run (Shift+Enter while editing)">Run</button>
          <button type="button" className="run-btn" onMouseDown={keep} onClick={() => (editing ? save() : startEdit())}>{editing ? 'Done' : 'Edit'}</button>
          {edited !== null && !editing && (
            <button type="button" className="run-btn" onMouseDown={keep} onClick={() => void runs.edit(ref, null)} title="Back to Lerna’s code">Reset</button>
          )}
          {/* Stop ends the lesson's current run: a block still waiting its turn must not offer it. */}
          {running && live?.status !== 'waiting' && <button type="button" className="run-btn" onMouseDown={keep} onClick={() => void control(runs.stop())}>Stop</button>}
          <span className="run-more" ref={more}>
            <button type="button" className="run-btn" onMouseDown={keep} onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-label="More">⋯</button>
            {menu && (
              <span className="run-menu" role="menu">
                <button type="button" role="menuitem" onMouseDown={keep} onClick={() => { setMenu(false); void runs.runEarlier(ref); }}>Run earlier blocks</button>
                <button type="button" role="menuitem" onMouseDown={keep} onClick={() => { setMenu(false); void control(runs.restart()); }}>Restart session</button>
              </span>
            )}
          </span>
          {edited !== null && <span className="run-mark">edited</span>}
          {originalChanged && <span className="run-mark run-changed" title="Lerna’s code for this block changed since you edited or ran it">original changed</span>}
          {running && (
            <span className="run-state" aria-live="polite">
              {live?.status === 'waiting' ? 'waiting…' : live?.status === 'preparing' ? 'installing…' : 'running…'}
            </span>
          )}
          {editing && <span className="run-hint">⇧↵ run · ⌘↵ save · esc cancel</span>}
        </div>

        <div className="run-out">
          {streaming && live.settingUp.length > 0 && (
            <p className="run-note" aria-live="polite">Setting up {live.settingUp.join(', ')}, then running again…</p>
          )}
          <RunOutputView outputs={outputs} status={status} />
          {live?.installFailed.map((f) => (
            <p key={f.pkg} className="run-failed">
              Couldn’t install {f.pkg}: {f.message}{' '}
              <button type="button" className="run-btn" onMouseDown={keep} onClick={doRun}>Retry</button>
            </p>
          ))}
          {live?.failed && (
            <p className="run-failed">
              {live.failed.message}
              {live.failed.fix && <><br /><code className="run-fix">{live.failed.fix}</code></>}
            </p>
          )}
          {ctlError && <p className="run-failed" role="alert">{ctlError}</p>}
          <InstallNotice installs={installs} />
        </div>

        {isFirst && runs.preparing.length > 0 && <p className="run-prep">Preparing {runs.preparing.join(', ')}…</p>}
      </div>
    </div>
  );
}
