// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TeacherMessage } from '@/components/TeacherMessage';
import { SelectionPopover } from '@/components/SelectionPopover';
import { CodeRunsContext, type CodeRuns } from '@/components/useCodeRuns';
import { plainText } from '@/lib/anchor/textQuote';
import type { CellView } from '@/lib/run/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const content = 'Intro text.\n\n```python\nprint(1)\n```\n\nMiddle.\n\n```js\nvar a = 1;\n```\n\n```py\nx = 2\n```\n\nEnd.';

function fakeRuns(cells: Partial<CellView>[] = []): CodeRuns {
  return {
    cell: (m, i) => cells.find((c) => c.messageId === m && c.index === i) as CellView | undefined,
    live: () => undefined,
    run: vi.fn(async () => 'ok' as const),
    stop: vi.fn(async () => null),
    restart: vi.fn(async () => null),
    edit: vi.fn(async () => {}),
    runEarlier: vi.fn(async () => {}),
    preparing: [],
    first: { messageId: 'm1', index: 0 },
  };
}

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
  // jsdom has no layout: give ranges empty geometry.
  const rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };
  Range.prototype.getClientRects = function () { return [] as unknown as DOMRectList; };
  Range.prototype.getBoundingClientRect = function () { return rect as DOMRect; };
});

describe('runnable code blocks', () => {
  it('runnable message keeps the same plainText', () => {
    const plain = mount(<TeacherMessage content={content} />).querySelector('article')!;
    const runs = fakeRuns([{ messageId: 'm1', index: 1, editedCode: 'x = 3\nprint(x)', output: [{ type: 'stdout', text: 'out\n' }], status: 'ok', originalHash: 'a', currentHash: 'a' }]);
    const runnable = mount(
      <CodeRunsContext.Provider value={runs}><TeacherMessage id="m1" content={content} /></CodeRunsContext.Provider>,
    ).querySelector('article')!;
    expect(runnable.querySelectorAll('.run-ui').length).toBe(2);
    expect(plainText(runnable)).toBe(plainText(plain));
  });

  it('only python blocks get a Run button', () => {
    const host = mount(<CodeRunsContext.Provider value={fakeRuns()}><TeacherMessage id="m1" content={content} /></CodeRunsContext.Provider>);
    const runButtons = [...host.querySelectorAll('button')].filter((b) => b.textContent === 'Run');
    expect(runButtons.length).toBe(2);
    expect(host.querySelectorAll('.runnable').length).toBe(2);
    // The js block stays a plain <pre>.
    const js = [...host.querySelectorAll('pre')].find((p) => p.textContent?.includes('var a'))!;
    expect(js.closest('.runnable')).toBeNull();
  });

  it('a streaming message gets no Run', () => {
    const host = mount(<CodeRunsContext.Provider value={fakeRuns()}><TeacherMessage content={content} streaming /></CodeRunsContext.Provider>);
    expect(host.querySelectorAll('.run-ui').length).toBe(0);
  });

  it('edited block hides the original pre but keeps it in the DOM', () => {
    const runs = fakeRuns([{ messageId: 'm1', index: 0, editedCode: 'print(42)', originalHash: 'a', currentHash: 'a' }]);
    const host = mount(<CodeRunsContext.Provider value={runs}><TeacherMessage id="m1" content={content} /></CodeRunsContext.Provider>);
    const [first, second] = host.querySelectorAll<HTMLElement>('.runnable');
    const orig = first.querySelector(':scope > pre') as HTMLPreElement;
    expect(orig.hidden).toBe(true);
    expect(orig.textContent).toContain('print(1)');
    expect(first.querySelector('.run-ui')!.textContent).toContain('print(42)');
    expect(first.querySelector('.run-ui')!.textContent).toContain('edited');
    expect((second.querySelector(':scope > pre') as HTMLPreElement).hidden).toBe(false);
  });

  it('shows "original changed" when the teacher block changed under an edit', () => {
    const runs = fakeRuns([{ messageId: 'm1', index: 0, editedCode: 'print(42)', originalHash: 'a', currentHash: 'b' }]);
    const host = mount(<CodeRunsContext.Provider value={runs}><TeacherMessage id="m1" content={content} /></CodeRunsContext.Provider>);
    expect(host.querySelector('.run-ui')!.textContent).toMatch(/original changed/i);
  });

  it('shows the quiet install notice with version on hover', () => {
    const runs = fakeRuns([{ messageId: 'm1', index: 0, status: 'ok', output: [], originalHash: 'a', currentHash: 'a',
      installs: [{ pkg: 'numpy', version: '2.1.0', at: 0, reason: 'import' }] }]);
    const host = mount(<CodeRunsContext.Provider value={runs}><TeacherMessage id="m1" content={content} /></CodeRunsContext.Provider>);
    const note = host.querySelector('.run-installed')!;
    expect(note.textContent).toBe('· set up numpy for you');
    expect(note.getAttribute('title')).toContain('numpy 2.1.0');
  });

  it('selection inside run UI does not open the ask popover', () => {
    const surface = createRef<HTMLDivElement>();
    const host = mount(
      <CodeRunsContext.Provider value={fakeRuns([{ messageId: 'm1', index: 0, status: 'ok', output: [{ type: 'stdout', text: 'hello out\n' }], originalHash: 'a', currentHash: 'a' }])}>
        <div ref={surface}>
          <TeacherMessage id="m1" content={content} />
          <SelectionPopover surfaceRef={surface} onDraft={() => {}} onAsk={() => {}} />
        </div>
      </CodeRunsContext.Provider>,
    );
    vi.useFakeTimers();
    try {
      const select = (start: Node, so: number, end: Node, eo: number) => {
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(start, so);
        r.setEnd(end, eo);
        sel.addRange(r);
        act(() => { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); vi.runAllTimers(); });
      };
      const text = (el: Element) => { const w = document.createTreeWalker(el, 4); return w.nextNode() as Text; };
      const out = host.querySelector('.run-out pre')!;
      const ps = host.querySelectorAll('article p');
      const middle = [...ps].find((p) => p.textContent === 'Middle.')!;
      // From inside the output into the following paragraph.
      select(text(out), 0, text(middle), 3);
      expect(host.querySelector('form.ask')).toBeNull();
      // Control: a plain selection in the lesson text does open it.
      const intro = [...ps].find((p) => p.textContent === 'Intro text.')!;
      select(text(intro), 0, text(intro), 5);
      expect(host.querySelector('form.ask')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Edit opens the editor; shift+enter saves and runs, Esc cancels', () => {
    const runs = fakeRuns();
    const host = mount(<CodeRunsContext.Provider value={runs}><TeacherMessage id="m1" content={content} /></CodeRunsContext.Provider>);
    const block = host.querySelector('.runnable')!;
    const button = (label: string) => [...block.querySelectorAll('button')].find((b) => b.textContent === label)!;
    const type = (ta: HTMLTextAreaElement, v: string) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, v);
      act(() => { ta.dispatchEvent(new Event('input', { bubbles: true })); });
    };
    const key = (el: Element, init: KeyboardEventInit) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init })); });

    act(() => { button('Edit').click(); });
    let ta = block.querySelector('textarea')!;
    expect(ta.value).toBe('print(1)');
    type(ta, 'print(7)');
    key(ta, { key: 'Escape' });
    expect(block.querySelector('textarea')).toBeNull();
    expect(runs.edit).not.toHaveBeenCalled();

    act(() => { button('Edit').click(); });
    ta = block.querySelector('textarea')!;
    type(ta, 'print(7)');
    const pageKeys = vi.fn();
    document.addEventListener('keydown', pageKeys);
    key(ta, { key: 'Enter', shiftKey: true });
    document.removeEventListener('keydown', pageKeys);
    expect(runs.edit).toHaveBeenCalledWith({ kind: 'lesson', messageId: 'm1', index: 0 }, 'print(7)');
    expect(runs.run).toHaveBeenCalledWith({ kind: 'lesson', messageId: 'm1', index: 0 }, 'print(7)');
    expect(pageKeys).not.toHaveBeenCalled();
  });

  it('installing after an error says what is being set up, instead of the first traceback', () => {
    const runs: CodeRuns = {
      ...fakeRuns(),
      live: () => ({ status: 'preparing', outputs: [], installs: [], preparing: [], installFailed: [], settingUp: ['torch'], held: [{ type: 'error', ename: 'NameError', evalue: 'x', traceback: 'Traceback' }] }),
    };
    const host = mount(<CodeRunsContext.Provider value={runs}><TeacherMessage id="m1" content={content} /></CodeRunsContext.Provider>);
    const out = host.querySelector('.runnable .run-out')!;
    expect(out.textContent).toContain('Setting up torch, then running again…');
    expect(out.textContent).not.toContain('Traceback');
  });

  it('a waiting block shows "waiting…" and no Stop', () => {
    const runs: CodeRuns = {
      ...fakeRuns(),
      live: (_m, i) => ({ status: i === 0 ? 'waiting' : 'running', outputs: [], installs: [], preparing: [], installFailed: [], settingUp: [], held: [] }),
    };
    const host = mount(<CodeRunsContext.Provider value={runs}><TeacherMessage id="m1" content={content} /></CodeRunsContext.Provider>);
    const [waiting, running] = host.querySelectorAll('.runnable');
    const labels = (el: Element) => [...el.querySelectorAll('.run-bar > button')].map((b) => b.textContent);
    expect(labels(waiting)).not.toContain('Stop');
    expect(waiting.querySelector('.run-state')!.textContent).toBe('waiting…');
    expect(labels(running)).toContain('Stop');
  });

  it('the editor starts from the block as rendered (a ~~~ fence with \\( \\))', () => {
    const md = 'See:\n\n~~~python\nprint("\\(x\\)")\n~~~\n';
    const host = mount(<CodeRunsContext.Provider value={fakeRuns()}><TeacherMessage id="m1" content={md} /></CodeRunsContext.Provider>);
    const block = host.querySelector('.runnable')!;
    const shown = block.querySelector(':scope > pre')!.textContent!.replace(/\n$/, '');
    act(() => { [...block.querySelectorAll('button')].find((b) => b.textContent === 'Edit')!.click(); });
    expect(block.querySelector('textarea')!.value).toBe(shown);
  });
});
