'use client';

import { useState } from 'react';
import { isCodeAnchor, type SideQuestion } from '@/lib/types';

/** "N hidden side questions": closed pins, each reopenable. */
export function HiddenPins({ closed, elsewhere = [], numbers, onReopen }: {
  closed: SideQuestion[];
  /** Open or collapsed pins on files other than the open one (repo lessons): listed with the file name. */
  elsewhere?: SideQuestion[];
  numbers: Record<string, number>;
  onReopen: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const count = closed.length + elsewhere.length;
  if (!count) return null;
  return (
    <div className={`hidden-pins${open ? ' is-open' : ''}`}>
      {open && (
        <ul>
          {elsewhere.map((q) => (
            <li key={q.id} data-elsewhere-id={q.id}>
              <span className="pin-num">{numbers[q.id]}</span>
              <span className="hidden-text">
                <span className="hidden-q">{q.question}</span>
                <span className="hidden-quote">{isCodeAnchor(q.anchor) ? q.anchor.path.split('/').pop() : ''}</span>
              </span>
              <button type="button" onClick={() => onReopen(q.id)}>Open</button>
            </li>
          ))}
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
        {closed.length ? `${count} hidden side question${count === 1 ? '' : 's'}` : `${count} side question${count === 1 ? '' : 's'} in other files`}
      </button>
    </div>
  );
}
