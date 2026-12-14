'use client';

import { useState } from 'react';
import type { SideQuestion } from '@/lib/types';

/** "N hidden side questions": closed pins, each reopenable. */
export function HiddenPins({ closed, numbers, onReopen }: {
  closed: SideQuestion[];
  numbers: Record<string, number>;
  onReopen: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!closed.length) return null;
  return (
    <div className={`hidden-pins${open ? ' is-open' : ''}`}>
      {open && (
        <ul>
          {closed.map((q) => (
            <li key={q.id}>
              <span className="pin-num">{numbers[q.id]}</span>
              <span className="hidden-text">
                <span className="hidden-q">{q.question}</span>
                <span className="hidden-quote">“{q.anchor.exact}”</span>
              </span>
              <button type="button" onClick={() => onReopen(q.id)}>Reopen</button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="hidden-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {closed.length} hidden side question{closed.length === 1 ? '' : 's'}
      </button>
    </div>
  );
}
