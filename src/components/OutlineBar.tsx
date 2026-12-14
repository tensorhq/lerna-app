'use client';

import Link from 'next/link';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Lesson, OutlineStep } from '@/lib/types';
import { newStepId } from '@/lib/teacher/outline';
import { chooseTrackMode, narrower, type TrackMode } from '@/lib/client/track';

/** An editor row. `id` is the step's stable id and must go back to the server unchanged. */
type Row = { key: number; id: string; title: string; done: boolean };
let keySeq = 0;

/**
 * Jumping to step i makes it current: steps before it count as done and it becomes not-done, so the
 * server (which keeps currentStep = first not-done step) stays there after the next turn.
 */
export function jumpTo(rows: OutlineStep[], i: number): OutlineStep[] {
  return rows.map((s, k) => (k < i ? { ...s, done: true } : k === i ? { ...s, done: false } : s));
}

/** The lesson plan: a slim track of steps (done / current), with an editor for the plan. */
export function OutlineBar({ lesson, busy, onSave, mode, onMode, book }: {
  lesson: Lesson;
  /** The lesson's book menu (move, folders), shown before the title. */
  book?: ReactNode;
  /** The main column's view; the toggle shows only when `onMode` is given. */
  mode?: 'lesson' | 'notes';
  onMode?: (mode: 'lesson' | 'notes') => void;
  /** A turn is running: saving now could let its step-done marker land on the wrong step (the server refuses too). */
  busy: boolean;
  onSave: (outline: OutlineStep[], currentStep: number) => void;
}) {
  const [editing, setEditing] = useState<Row[] | null>(null);
  const { outline, currentStep } = lesson;
  const total = outline.length;
  const doneCount = outline.filter((s) => s.done).length;

  const [currentKey, setCurrentKey] = useState<number | null>(null);
  const startEdit = () => {
    const rows = outline.map((s) => ({ key: ++keySeq, ...s }));
    setCurrentKey(rows[currentStep]?.key ?? null);
    setEditing(rows);
  };
  const commit = (rows: Row[], jumpKey?: number) => {
    const kept = rows.filter((r) => r.title.trim());
    let steps: OutlineStep[] = kept.map((r) => ({ id: r.id, title: r.title.trim(), done: r.done }));
    const jump = jumpKey === undefined ? -1 : kept.findIndex((r) => r.key === jumpKey);
    let current: number;
    if (jump !== -1) { steps = jumpTo(steps, jump); current = jump; }
    else { const idx = steps.findIndex((s) => !s.done); current = idx === -1 ? steps.length : idx; }
    onSave(steps, current);
    setEditing(null);
  };
  const move = (i: number, d: -1 | 1) => setEditing((rows) => {
    if (!rows) return rows;
    const j = i + d;
    if (j < 0 || j >= rows.length) return rows;
    const n = [...rows];
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });
  const patch = (i: number, p: Partial<Row>) => setEditing((rows) => rows && rows.map((r, k) => (k === i ? { ...r, ...p } : r)));

  // The title and the track share one slot. A hidden copy of the full track gives its real widths; the
  // widest mode that fits is shown, and if the row still overflows (late fonts) it steps down again.
  const midRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const measureRef = useRef<HTMLOListElement>(null);
  const trackRef = useRef<HTMLOListElement>(null);
  const [fit, setFit] = useState<TrackMode>('current');
  const shown = Math.min(currentStep, total - 1);
  const outlineKey = outline.map((s) => `${s.done ? 1 : 0}${s.title}`).join('\n');
  useLayoutEffect(() => {
    const mid = midRef.current;
    const probe = measureRef.current;
    if (!mid || !probe) return;
    const measure = () => {
      const stepTitle = probe.querySelector<HTMLElement>('.step-title');
      const titleW = stepTitle ? stepTitle.getBoundingClientRect().width + parseFloat(getComputedStyle(stepTitle).marginLeft || '0') : 0;
      setFit(chooseTrackMode({
        space: mid.clientWidth,
        titleWidth: titleRef.current?.scrollWidth ?? 0,
        track: { full: Math.ceil(probe.getBoundingClientRect().width), stepTitle: Math.floor(titleW) },
      }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(mid);
    ro.observe(probe);
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [outlineKey, currentStep, lesson.title]);
  // Safety net: the track never shrinks in 'full'/'dots', so an overflowing slot means a step down.
  useLayoutEffect(() => {
    const mid = midRef.current;
    const track = trackRef.current;
    if (!mid || !track || fit === 'current') return;
    if (track.getBoundingClientRect().right > mid.getBoundingClientRect().right + 1) setFit(narrower(fit));
  }, [fit]);

  const stepLabel = (s: OutlineStep, i: number) => `${i + 1}. ${s.title}${s.done ? ' (done)' : i === currentStep ? ' (current)' : ''}`;

  return (
    <header className="outline">
      <div className="outline-row">
        <Link href="/" className="brand" title="All lessons">Lerna</Link>
        {book && <><span className="outline-sep" aria-hidden>·</span>{book}</>}
        <span className="outline-sep" aria-hidden>·</span>
        <div className="outline-mid" ref={midRef}>
          <h1 className="outline-title" title={lesson.title} ref={titleRef}>{lesson.title}</h1>
          {total > 0 && (
            <ol className="track is-full track-probe" ref={measureRef} aria-hidden>
              {outline.map((s, i) => (
                <li key={i} className={`step${s.done ? ' is-done' : ''}${i === currentStep ? ' is-current' : ''}`}>
                  <span className="step-dot">{s.done ? '✓' : i + 1}</span>
                  {i === shown && <span className="step-title">{s.title}</span>}
                </li>
              ))}
            </ol>
          )}
          {total > 0 && (
            <ol className={`track is-${fit}`} ref={trackRef} aria-label="Lesson plan">
              {outline.map((s, i) => (fit === 'current' && i !== shown) ? null : (
                <li key={i} className={`step${s.done ? ' is-done' : ''}${i === currentStep ? ' is-current' : ''}`} title={stepLabel(s, i)}>
                  <span className="step-dot" aria-hidden>{s.done ? '✓' : i + 1}</span>
                  {i === shown && fit !== 'dots' && <span className="step-title">{s.title}</span>}
                  {(fit === 'dots' || i !== shown) && <span className="sr-only">{stepLabel(s, i)}</span>}
                </li>
              ))}
            </ol>
          )}
        </div>
        {total > 0 && <span className="outline-count" title={`${doneCount} of ${total} steps done`}>{doneCount}/{total}</span>}
        {onMode && (
          <div className="view-toggle" role="group" aria-label="View">
            {(['lesson', 'notes'] as const).map((m) => (
              <button key={m} type="button" className={mode === m ? 'is-on' : undefined} aria-pressed={mode === m} onClick={() => onMode(m)}>
                {m === 'lesson' ? 'Lesson' : 'Notes'}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="ghost small outline-plan" onClick={() => (editing ? setEditing(null) : startEdit())} aria-expanded={!!editing}>
          {editing ? 'Close plan' : 'Plan'}
        </button>
      </div>

      {editing && (
        <div className="plan">
          <p className="plan-note">Lerna follows this plan. Side questions never change it; you can.</p>
          <ol>
            {editing.map((r, i) => (
              <li key={r.key} className={`plan-row${r.done ? ' is-done' : ''}${r.key === currentKey ? ' is-current' : ''}`}>
                <span className="step-dot" aria-hidden>{r.done ? '✓' : i + 1}</span>
                <input value={r.title} onChange={(e) => patch(i, { title: e.target.value })} aria-label={`Step ${i + 1} title`} />
                <button type="button" className="icon" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">↑</button>
                <button type="button" className="icon" onClick={() => move(i, 1)} disabled={i === editing.length - 1} aria-label="Move down">↓</button>
                <button type="button" className="ghost small" onClick={() => commit(editing, r.key)} disabled={busy} title="Make this the current step">Jump here</button>
                <button type="button" className="icon" onClick={() => setEditing(editing.filter((_, k) => k !== i))} aria-label="Remove step">×</button>
              </li>
            ))}
          </ol>
          <div className="plan-foot">
            <button type="button" className="ghost small" onClick={() => setEditing([...editing, { key: ++keySeq, id: newStepId(), title: '', done: false }])}>+ Add step</button>
            <span className="spacer" />
            <button type="button" className="ghost small" onClick={() => setEditing(null)}>Cancel</button>
            {busy && <span className="plan-busy">Saving is available when Lerna finishes.</span>}
            <button type="button" className="small" onClick={() => commit(editing)} disabled={busy}>Save plan</button>
          </div>
        </div>
      )}
    </header>
  );
}
