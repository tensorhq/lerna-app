'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PluggableList } from 'unified';
import { Markdown } from '@/components/Markdown';
import { layoutPins } from '@/lib/pins/layout';
import { remarkSide } from '@/lib/notes/remarkSide';
import type { NotesSection } from '@/lib/notes/sections';

const DEFAULT_H = 80;
const GAP = 10;

type MarginNote = { id: string; stepId: string; text: string };

/**
 * The lesson's live notes: one section per outline step, with each side question as a numbered
 * margin note beside the paragraph it is about. Renders the main column and the gutter (it sits in
 * the lesson page's two-column surface). On narrow screens the margin notes flow under their section.
 */
export function NotesView({ sections, numbers, questions = {}, linkFor, header, footer }: {
  sections: NotesSection[];
  /** Side id → pin number, as in the lesson page. */
  numbers: Record<string, number>;
  /** Side id → question text. */
  questions?: Record<string, string>;
  /** An optional link for a section heading. */
  linkFor?: (stepId: string) => string | undefined;
  /** Shown above the sections and below them, in the main column (a book's chapter heading and end matter). */
  header?: ReactNode;
  footer?: ReactNode;
}) {
  const plugins = useMemo<PluggableList>(() => [[remarkSide, { numbers }]], [numbers]);
  const columnRef = useRef<HTMLElement>(null);
  const gutterRef = useRef<HTMLElement>(null);
  const [anchors, setAnchors] = useState<Record<string, number>>({});
  const [heights, setHeights] = useState<Record<string, number>>({});
  const els = useRef(new Map<string, HTMLDivElement>());
  const ro = useRef<ResizeObserver | null>(null);

  const margins = useMemo<MarginNote[]>(() => sections.flatMap((s) =>
    s.body === null ? [] : Object.entries(s.margins).map(([id, text]) => ({ id, stepId: s.stepId, text }))), [sections]);

  // Where each margin note's side-ref sits, relative to the gutter's top (a side whose token is
  // missing sits at its section's end).
  useLayoutEffect(() => {
    const column = columnRef.current;
    const gutter = gutterRef.current;
    if (!column || !gutter) return;
    const measure = () => {
      const base = gutter.getBoundingClientRect().top;
      const next: Record<string, number> = {};
      for (const m of margins) {
        const ref = column.querySelector(`[data-side="${CSS.escape(m.id)}"]`);
        const section = column.querySelector(`[data-step="${CSS.escape(m.stepId)}"]`);
        const r = ref?.getBoundingClientRect();
        const top = r ? r.top : section ? section.getBoundingClientRect().bottom - 24 : null;
        if (top !== null) next[m.id] = Math.max(0, Math.round(top - base - 4));
      }
      setAnchors((a) => (JSON.stringify(a) === JSON.stringify(next) ? a : next));
    };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(column);
    return () => obs.disconnect();
  }, [margins, sections]);

  useEffect(() => {
    ro.current = new ResizeObserver((entries) => {
      setHeights((h) => {
        let changed = false;
        const n = { ...h };
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.noteId!;
          const v = Math.ceil((e.target as HTMLElement).offsetHeight);
          if (n[id] !== v) { n[id] = v; changed = true; }
        }
        return changed ? n : h;
      });
    });
    for (const el of els.current.values()) ro.current.observe(el);
    return () => ro.current?.disconnect();
  }, []);

  const placed = margins.filter((m) => anchors[m.id] !== undefined);
  const tops = useMemo(() => Object.fromEntries(layoutPins(
    placed.map((m) => ({ id: m.id, anchorTop: anchors[m.id], height: heights[m.id] ?? DEFAULT_H })), GAP,
  ).map((t) => [t.id, t.top])), [placed, anchors, heights]);
  const bottom = Math.max(0, ...placed.map((m) => (tops[m.id] ?? 0) + (heights[m.id] ?? DEFAULT_H)));

  const noteBody = (m: MarginNote) => (
    <>
      <p className="mnote-q">
        <span className="pin-num" aria-hidden>{numbers[m.id] ?? '•'}</span>
        {questions[m.id] ?? 'Side question'}
      </p>
      {m.text && <div className="mnote-a"><Markdown text={m.text} /></div>}
    </>
  );

  return (
    <>
      <main ref={columnRef} className="column notes">
        {header}
        {sections.length === 0 && <p className="notes-empty">Notes appear once the lesson has a plan.</p>}
        {sections.map((s) => {
          const href = linkFor?.(s.stepId);
          const title = <><span className="notes-num">{s.index + 1}</span>{s.title}</>;
          const sideNotes = margins.filter((m) => m.stepId === s.stepId);
          return (
            <section key={s.stepId} className="notes-section" data-step={s.stepId}>
              <header className="notes-head">
                <h2>{href ? <a href={href}>{title}</a> : title}</h2>
                {s.updating
                  ? <span className="notes-status">updating<span className="dots" aria-hidden /></span>
                  : s.status === 'draft' && <span className="notes-status">draft</span>}
              </header>
              {s.body !== null
                ? <div className="teacher notes-body"><Markdown text={s.body} remarkPlugins={plugins} /></div>
                : <p className="notes-empty">Notes appear as this step is taught.</p>}
              {sideNotes.length > 0 && (
                <ol className="notes-inline" aria-label="Margin notes">
                  {sideNotes.map((m) => <li key={m.id} className="mnote">{noteBody(m)}</li>)}
                </ol>
              )}
            </section>
          );
        })}
        {footer}
      </main>

      <aside ref={gutterRef} className="gutter notes-gutter" aria-label="Margin notes" style={{ minHeight: bottom }}>
        {placed.map((m) => (
          <div
            key={m.id}
            data-note-id={m.id}
            ref={(el) => {
              if (el) { els.current.set(m.id, el); ro.current?.observe(el); }
              else { const old = els.current.get(m.id); if (old) ro.current?.unobserve(old); els.current.delete(m.id); }
            }}
            className="mnote is-placed"
            style={{ top: tops[m.id] ?? 0 }}
          >
            {noteBody(m)}
          </div>
        ))}
      </aside>
    </>
  );
}
