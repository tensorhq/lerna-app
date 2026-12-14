'use client';

import { useLayoutEffect, useRef } from 'react';
import { Pin } from '@/components/Pin';
import type { SideStream } from '@/components/useLesson';
import type { Folder, PinState, SideQuestion, SideTurn } from '@/lib/types';

/**
 * Side questions on one of Lerna's replies, in a paper lesson: shown under the reply as expandable
 * notes. Open = expanded (the full pin), collapsed = folded to one line; closed ones are in HiddenPins.
 */
export function InlinePins({
  pins, numbers, turns, folders, streams, hoveredId, focusId, onHover, onState, onFollowUp,
}: {
  pins: SideQuestion[];
  numbers: Record<string, number>;
  turns: Record<string, SideTurn[]>;
  folders?: Folder[];
  streams: Record<string, SideStream>;
  hoveredId: string | null;
  focusId: string | null;
  onHover: (id: string | null) => void;
  onState: (id: string, state: PinState) => void;
  onFollowUp: (id: string, text: string) => void;
}) {
  const els = useRef(new Map<string, HTMLDivElement>());

  useLayoutEffect(() => {
    if (!focusId) return;
    els.current.get(focusId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focusId]);

  const shown = pins.filter((p) => p.state !== 'closed');
  if (!shown.length) return null;

  return (
    <div className="inline-pins" aria-label="Side questions">
      {shown.map((p) => (
        <div
          key={p.id}
          data-pin-id={p.id}
          ref={(el) => { if (el) els.current.set(p.id, el); else els.current.delete(p.id); }}
          className={`inline-pin${p.state === 'collapsed' ? ' is-folded' : ''}${p.id === hoveredId ? ' is-hot' : ''}${p.id === focusId ? ' is-focus' : ''}`}
          onMouseEnter={() => onHover(p.id)}
          onMouseLeave={() => onHover(null)}
        >
          {p.state === 'collapsed'
            ? (
              <button type="button" className="inline-pin-fold" aria-expanded={false} onClick={() => onState(p.id, 'open')}
                title={`Expand: ${p.question}`}>
                <span className="pin-num">{numbers[p.id]}</span>
                <span className="inline-pin-q">{p.question}</span>
              </button>
            )
            : (
              <Pin
                sq={p}
                number={numbers[p.id]}
                turns={turns[p.id] ?? []}
                folders={folders}
                stream={streams[p.id]}
                linkify
                onCollapse={() => onState(p.id, 'collapsed')}
                onClose={() => onState(p.id, 'closed')}
                onFollowUp={(t) => onFollowUp(p.id, t)}
              />
            )}
        </div>
      ))}
    </div>
  );
}
