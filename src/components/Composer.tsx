'use client';

import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** What goes above the composer (asking bars, dropped files, hidden pins); null when there is nothing. */
export function composerAbove(...parts: ReactNode[]): ReactNode {
  const shown = parts.filter((p) => p !== null && p !== undefined && p !== false && p !== '');
  return shown.length ? <>{shown.map((p, i) => <Fragment key={i}>{p}</Fragment>)}</> : null;
}

/**
 * Reply to Lerna. Disabled while a lesson turn is running; Enter sends, Shift+Enter breaks.
 * The draft is cleared on send and restored if the turn fails.
 */
export function Composer({ disabled, status, onSend, above, draft = '' }: {
  disabled: boolean;
  status?: string;
  /** Shown right-aligned just above the field, in the composer's sticky block (so it never covers the buttons). */
  above?: ReactNode;
  /** Resolves false if the turn failed: the text is given back so it isn't lost. */
  onSend: (text: string) => Promise<boolean>;
  /** Text the field opens with (a message held unsent when the reader last left). */
  draft?: string;
}) {
  const [text, setText] = useState(draft);
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const send = (t: string) => {
    const v = t.trim();
    if (!v || disabled) return;
    setText('');
    const restore = () => setText((cur) => cur || v);
    onSend(v).then((ok) => { if (!ok) restore(); }, restore);
  };

  return (
    <form className={`composer${disabled ? ' is-disabled' : ''}`} onSubmit={(e) => { e.preventDefault(); send(text); }}>
      {above && <div className="composer-above">{above}</div>}
      <textarea
        ref={ref}
        rows={1}
        maxLength={20000}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); }
        }}
        placeholder={disabled ? (status ?? 'Lerna is writing…') : 'Answer, ask Lerna, or say “continue”'}
        aria-label="Message to Lerna"
      />
      <div className="composer-actions">
        {!text.trim() && (
          <button type="button" className="ghost" disabled={disabled} onClick={() => send('continue')}>Continue</button>
        )}
        <button type="submit" disabled={disabled || !text.trim()}>Send</button>
      </div>
    </form>
  );
}
