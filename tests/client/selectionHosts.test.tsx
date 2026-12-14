// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SelectionPopover } from '@/components/SelectionPopover';
import { TeacherMessage } from '@/components/TeacherMessage';
import type { Anchor } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => { root.render(node); });
  return host;
}
afterEach(() => {
  act(() => { for (const r of roots) r.unmount(); });
  roots = [];
  document.body.innerHTML = '';
});

beforeAll(() => {
  const rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };
  Range.prototype.getClientRects = function () { return [] as unknown as DOMRectList; };
  Range.prototype.getBoundingClientRect = function () { return rect as DOMRect; };
});

function TextLayer({ page, text }: { page: number; text: string }) {
  return (
    <section className="paper-page" data-paper-page={page}>
      <div className="textLayer" data-paper-text="" data-paper-id="1706.03762v7" data-page={page}><span>{text}</span></div>
    </section>
  );
}

const first = (el: Element) => document.createTreeWalker(el, 4).nextNode() as Text;
function select(start: Node, so: number, end: Node, eo: number) {
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  const r = document.createRange();
  r.setStart(start, so);
  r.setEnd(end, eo);
  sel.addRange(r);
  act(() => { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); vi.runAllTimers(); });
}

function Page({ onAsk }: { onAsk: (a: Anchor, q: string) => void }) {
  const paper = createRef<HTMLDivElement>();
  const coach = createRef<HTMLDivElement>();
  return (
    <div>
      <div ref={paper} className="paper-surface">
        <TextLayer page={1} text="Attention is all you need." />
        <TextLayer page={2} text="We replace the softmax." />
        <SelectionPopover surfaceRef={paper} onDraft={() => {}} onAsk={onAsk} />
      </div>
      <div ref={coach} className="coach">
        <TeacherMessage id="m1" content="Read the abstract first." />
        <SelectionPopover surfaceRef={coach} onDraft={() => {}} onAsk={onAsk} />
      </div>
    </div>
  );
}

describe('selection hosts', () => {
  it('a selection in one text layer opens the paper popover with a paper anchor', () => {
    const onAsk = vi.fn();
    const host = mount(<Page onAsk={onAsk} />);
    vi.useFakeTimers();
    try {
      const t = first(host.querySelector('[data-page="1"]')!);
      select(t, 17, t, 20);
      const forms = host.querySelectorAll('form.ask');
      expect(forms.length).toBe(1);
      expect(host.querySelector('.paper-surface form.ask')).not.toBeNull();
      const ta = forms[0].querySelector('textarea')!;
      act(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        set.call(ta, 'Why?');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => { forms[0].dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
      expect(onAsk).toHaveBeenCalledWith({ kind: 'paper', paperId: '1706.03762v7', page: 1, exact: 'you', prefix: 'Attention is all ', suffix: ' need.' }, 'Why?');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a selection spanning the text layers of pages 1 and 2 shows no popover', () => {
    const host = mount(<Page onAsk={() => {}} />);
    vi.useFakeTimers();
    try {
      select(first(host.querySelector('[data-page="1"]')!), 3, first(host.querySelector('[data-page="2"]')!), 5);
      expect(host.querySelector('form.ask')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('with two popovers, a selection in the coach column opens only the coach one', () => {
    const host = mount(<Page onAsk={() => {}} />);
    vi.useFakeTimers();
    try {
      const t = first(host.querySelector('article p')!);
      select(t, 0, t, 4);
      expect(host.querySelectorAll('form.ask').length).toBe(1);
      expect(host.querySelector('.coach form.ask')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
