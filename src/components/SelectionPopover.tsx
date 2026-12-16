'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { anchorHost } from '@/lib/anchor/hosts';
import { offsetsFromRange, plainText, rangeFromOffsets } from '@/lib/anchor/textQuote';
import { trimSpan } from '@/lib/client/text';
import type { Anchor } from '@/lib/types';

type Draft = { anchor: Anchor; range: Range; left: number; top: number };

function inRunUi(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return !!el?.closest('[data-anchor-skip]');
}

/**
 * Watches text selections. A selection inside a single anchor host under `surfaceRef` (a finished
 * teacher message, one PDF page's text layer, or an open file's lines, widened to whole lines) shows an
 * "Ask" popover; anything else (outside hosts, across hosts, in another surface with its own popover)
 * shows nothing.
 */
export function SelectionPopover({ surfaceRef, onDraft, onAsk }: {
  surfaceRef: RefObject<HTMLElement | null>;
  onDraft: (r: Range | null) => void;
  onAsk: (anchor: Anchor, question: string) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [question, setQuestion] = useState('');
  const box = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;

  const close = () => { setDraft(null); setQuestion(''); onDraft(null); };

  useEffect(() => {
    const pick = () => {
      const surface = surfaceRef.current;
      const sel = window.getSelection();
      if (!surface || !sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const r = sel.getRangeAt(0);
      // Selections touching run UI (output, editor, buttons) are not lesson text.
      if (inRunUi(r.startContainer) || inRunUi(r.endContainer)) return;
      const host = anchorHost(r.startContainer);
      if (!host || anchorHost(r.endContainer)?.el !== host.el || !surface.contains(host.el)) return;
      const msg = host.el;
      const off = offsetsFromRange(msg, r);
      if (!off) return;
      const plain = plainText(msg);
      const trimmed = trimSpan(plain, off.start, off.end);
      if (!trimmed) return;
      const span = host.snap?.(plain, trimmed.start, trimmed.end) ?? trimmed;
      const anchor = host.anchor(plain, span.start, span.end);
      const range = rangeFromOffsets(msg, span.start, span.end);
      const rects = Array.from(range.getClientRects()).filter((x) => x.width > 0);
      const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
      const base = surface.getBoundingClientRect();
      const col = msg.getBoundingClientRect();
      const width = 320;
      const left = Math.min(Math.max(last.left - base.left - 24, col.left - base.left), col.right - base.left - width);
      setDraft({ anchor, range, left: Math.max(0, left), top: last.bottom - base.top + 10 });
      setQuestion('');
      onDraft(range);
    };
    const onUp = (e: MouseEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      // Let the browser finalize the selection first.
      setTimeout(pick, 0);
    };
    const onKey = (e: KeyboardEvent) => { if (e.shiftKey) setTimeout(pick, 0); };
    // Start typing right away: a printable key while the popover is open goes into it.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!draftRef.current || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
      input.current?.focus();
    };
    const onDown = (e: MouseEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      if (draftRef.current) { setDraft(null); onDraft(null); }
    };
    document.addEventListener('mouseup', onUp);
    document.addEventListener('keyup', onKey);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('keyup', onKey);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onDown);
    };
  }, [surfaceRef, onDraft]);

  if (!draft) return null;

  const submit = () => {
    const q = question.trim();
    if (!q) return;
    onAsk(draft.anchor, q);
    window.getSelection()?.removeAllRanges();
    close();
  };

  return (
    <form
      ref={box}
      className="ask"
      style={{ left: draft.left, top: draft.top }}
      onSubmit={(e) => { e.preventDefault(); submit(); }}
    >
      <label className="ask-label" htmlFor="ask-input">Ask in the margin</label>
      <textarea
        id="ask-input"
        ref={input}
        rows={2}
        maxLength={2000}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onFocus={() => onDraft(draft.range)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); close(); }
          else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }}
        placeholder="What does this mean? Why? Example?"
      />
      <div className="ask-foot">
        <span>Enter to ask · Esc to cancel</span>
        <button type="submit" disabled={!question.trim()}>Ask</button>
      </div>
    </form>
  );
}
