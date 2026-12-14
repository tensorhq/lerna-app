'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { layoutPins } from '@/lib/pins/layout';
import { Pin } from '@/components/Pin';
import type { AnchorGeo } from '@/components/useAnchors';
import type { SideStream } from '@/components/useLesson';
import type { Folder, SideQuestion, SideTurn } from '@/lib/types';

const DEFAULT_H = 140;
const GAP = 12;

/**
 * The right margin. Open pins are placed beside their anchors (layoutPins pushes them down to avoid
 * overlap) and re-laid out whenever a pin's height changes. A thin leader joins each pin to its line.
 */
export function PinGutter({
  pins, numbers, geo, turns, folders, streams, hoveredId, focusId, onHover, onState, onFollowUp, linkify = false,
}: {
  pins: SideQuestion[];
  numbers: Record<string, number>;
  geo: Record<string, AnchorGeo>;
  turns: Record<string, SideTurn[]>;
  folders?: Folder[];
  streams: Record<string, SideStream>;
  hoveredId: string | null;
  focusId: string | null;
  onHover: (id: string | null) => void;
  onState: (id: string, state: 'collapsed' | 'closed') => void;
  onFollowUp: (id: string, text: string) => void;
  /** In a paper lesson: pin answers' `paper:"…"` references become links. */
  linkify?: boolean;
}) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const els = useRef(new Map<string, HTMLDivElement>());
  const ro = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    ro.current = new ResizeObserver((entries) => {
      setHeights((h) => {
        let changed = false;
        const n = { ...h };
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.pinId!;
          const v = Math.ceil((e.target as HTMLElement).offsetHeight);
          if (n[id] !== v) { n[id] = v; changed = true; }
        }
        return changed ? n : h;
      });
    });
    for (const el of els.current.values()) ro.current.observe(el);
    return () => ro.current?.disconnect();
  }, []);

  const placed = pins.filter((p) => geo[p.id]);
  const layout = useMemo(() => {
    const tops = layoutPins(
      placed.map((p) => ({ id: p.id, anchorTop: Math.max(0, geo[p.id].top - 6), height: heights[p.id] ?? DEFAULT_H })),
      GAP,
    );
    return Object.fromEntries(tops.map((t) => [t.id, t.top]));
  }, [placed, geo, heights]);

  useLayoutEffect(() => {
    if (!focusId) return;
    els.current.get(focusId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focusId]);

  const bottom = Math.max(0, ...placed.map((p) => (layout[p.id] ?? 0) + (heights[p.id] ?? DEFAULT_H)));

  return (
    <aside className="gutter" aria-label="Side questions" style={{ minHeight: bottom }}>
      <svg className="leaders" aria-hidden>
        {placed.map((p) => {
          const g = geo[p.id];
          const first = g.rects[0];
          const y1 = first ? first.top + first.height / 2 : g.top + 12;
          const y2 = (layout[p.id] ?? 0) + 18;
          return (
            <path
              key={p.id}
              className={p.id === hoveredId ? 'is-hot' : undefined}
              d={`M 4 ${y1} C 28 ${y1}, 28 ${y2}, 52 ${y2}`}
            />
          );
        })}
      </svg>
      {placed.map((p) => (
        <div
          key={p.id}
          data-pin-id={p.id}
          ref={(el) => {
            if (el) { els.current.set(p.id, el); ro.current?.observe(el); }
            else { const old = els.current.get(p.id); if (old) ro.current?.unobserve(old); els.current.delete(p.id); }
          }}
          className={`pin${p.id === hoveredId ? ' is-hot' : ''}${p.id === focusId ? ' is-focus' : ''}${geo[p.id].found ? '' : ' is-lost'}`}
          style={{ top: layout[p.id] ?? 0 }}
          onMouseEnter={() => onHover(p.id)}
          onMouseLeave={() => onHover(null)}
        >
          <Pin
            sq={p}
            number={numbers[p.id]}
            turns={turns[p.id] ?? []}
            folders={folders}
            stream={streams[p.id]}
            linkify={linkify}
            onCollapse={() => onState(p.id, 'collapsed')}
            onClose={() => onState(p.id, 'closed')}
            onFollowUp={(t) => onFollowUp(p.id, t)}
          />
        </div>
      ))}
    </aside>
  );
}
