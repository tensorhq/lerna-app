// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CodeView, lineCount, type RepoFile } from '@/components/repo/CodeView';
import { SelectionPopover } from '@/components/SelectionPopover';
import { anchorHost, hostFor } from '@/lib/anchor/hosts';
import { plainText, resolveAnchor } from '@/lib/anchor/textQuote';
import { rangeForLines } from '@/lib/anchor/mdBlocks';
import { CodeLinksContext } from '@/components/repo/CodeLinks';
import type { Anchor, CodeAnchor } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RID = 'acme__demo@0123456789ab';
const TS = 'import { a } from "./a";\n\nexport function add(x: number, y: number) {\n  return x + y; // <b>sum</b>\n}\n';

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
  const rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };
  Range.prototype.getClientRects = function () { return [] as unknown as DOMRectList; };
  Range.prototype.getBoundingClientRect = function () { return rect as DOMRect; };
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

function View({ path, file, flash = null, onAsk }: { path: string | null; file?: RepoFile; flash?: { start: number; end: number } | null; onAsk?: (a: Anchor, q: string) => void }) {
  const scroller = createRef<HTMLDivElement>();
  const surface = createRef<HTMLDivElement>();
  return (
    <div ref={scroller}>
      <div ref={surface}>
        <CodeView repoId={RID} path={path} file={file} flash={flash} scrollerRef={scroller} />
        {onAsk && <SelectionPopover surfaceRef={surface} onDraft={() => {}} onAsk={onAsk} />}
      </div>
    </div>
  );
}
function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(node); });
}
const lines = () => Array.from(host.querySelectorAll<HTMLElement>('.code-line'));

describe('CodeView', () => {
  it('renders numbered lines, highlighted by the file extension, with the text escaped', () => {
    mount(<View path="src/add.ts" file={{ text: TS }} />);
    expect(lines().map((l) => l.dataset.n)).toEqual(['1', '2', '3', '4', '5']);
    expect(lines()[2].textContent).toBe('export function add(x: number, y: number) {\n');
    expect(host.querySelector('.code-line .hljs-keyword')?.textContent).toBe('import');
    expect(host.querySelector('b')).toBeNull();
    expect(lines()[3].textContent).toContain('<b>sum</b>');
    // The lines' plain text is the file's text, so anchors are offsets into it.
    expect(plainText(host.querySelector<HTMLElement>('[data-code-text]')!)).toBe(TS);
  });

  it('a block comment spanning lines is split into its lines', () => {
    mount(<View path="a.js" file={{ text: '/* one\ntwo */\nx = 1;' }} />);
    expect(lines().length).toBe(3);
    expect(lines()[1].querySelector('.hljs-comment')?.textContent).toBe('two */');
  });

  it('an unknown extension is plain text', () => {
    mount(<View path="notes.zzz" file={{ text: 'if x then y\n' }} />);
    expect(lines().length).toBe(1);
    expect(host.querySelector('.code-line span[class^="hljs"]')).toBeNull();
  });

  it('a file that is not shown says so; one still loading says it is opening', () => {
    mount(<View path="logo.png" file={{ notShown: true }} />);
    expect(host.textContent).toContain("This file isn't shown (binary or larger than 1 MB).");
    expect(host.querySelector('[data-code-text]')).toBeNull();
    act(() => { root!.render(<View path="src/add.ts" file={undefined} />); });
    expect(host.textContent).toContain('Opening src/add.ts');
  });

  it('flashes the linked lines briefly', () => {
    vi.useFakeTimers();
    mount(<View path="src/add.ts" file={{ text: TS }} flash={{ start: 3, end: 4 }} />);
    const f = host.querySelector<HTMLElement>('.code-flash')!;
    expect([f.dataset.start, f.dataset.end]).toEqual(['3', '4']);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(host.querySelector('.code-flash')).toBeNull();
  });

  it('counts lines the way the view shows them', () => {
    expect(lineCount('a\nb\n')).toBe(2);
    expect(lineCount('a\nb')).toBe(2);
    expect(lineCount('')).toBe(1);
  });
});

describe('code anchors', () => {
  it('a selection inside lines 3–4 asks with a code anchor on whole lines 3–4', () => {
    const onAsk = vi.fn();
    mount(<View path="src/add.ts" file={{ text: TS }} onAsk={onAsk} />);
    vi.useFakeTimers();
    const t3 = document.createTreeWalker(lines()[2], 4).nextNode() as Text; // "export"
    const t4 = lines()[3].querySelector('.hljs-keyword')!.firstChild as Text; // "return"
    const r = document.createRange();
    r.setStart(t3, 2);
    r.setEnd(t4, 3);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(r);
    act(() => { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); vi.runAllTimers(); });
    const ta = host.querySelector<HTMLTextAreaElement>('form.ask textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'Why?');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const a = onAsk.mock.calls[0][0] as CodeAnchor;
    expect(a).toMatchObject({ kind: 'code', repoId: RID, path: 'src/add.ts', startLine: 3, endLine: 4 });
    expect(a.exact).toBe('export function add(x: number, y: number) {\n  return x + y; // <b>sum</b>');
    expect(a.prefix).toBe(TS.slice(0, TS.indexOf('export')).slice(-32));
    expect(a.suffix).toBe('\n}\n');
  });

  it('a selection longer than the quote limit keeps its full line range', () => {
    const text = Array.from({ length: 60 }, (_, i) => `line ${i + 1} `.padEnd(50, 'x')).join('\n') + '\n';
    mount(<View path="long.txt" file={{ text }} />);
    const el = host.querySelector<HTMLElement>('[data-code-text]')!;
    const plain = plainText(el);
    const a = anchorHost(el.querySelector('.code-line')!.firstChild)!.anchor(plain, 2, plain.length - 3) as CodeAnchor;
    expect(a.exact.length).toBe(2000);
    expect([a.startLine, a.endLine]).toEqual([1, 60]);
  });

  it('a code anchor is re-found after lines shift', () => {
    mount(<View path="src/add.ts" file={{ text: TS }} />);
    const el = host.querySelector<HTMLElement>('[data-code-text]')!;
    const h = anchorHost(el.querySelector('.code-line')!.firstChild)!;
    const plain = plainText(el);
    const a = h.anchor(plain, plain.indexOf('return'), plain.indexOf('return') + 3) as CodeAnchor;
    expect([a.startLine, a.endLine]).toEqual([4, 4]);
    expect(hostFor(host, a)).toBe(el);
    const shifted = '// header\n// more\n' + TS;
    const off = resolveAnchor(shifted, a)!;
    expect(shifted.slice(off.start, off.end)).toBe('  return x + y; // <b>sum</b>');
  });
});

describe('a Markdown file shown formatted', () => {
  const MD = [
    '# Demo', //1
    '', //2
    '<p align="center">', //3
    '  <img src="https://example.com/logo.png" width="200"/>', //4
    '  <img src="assets/shot.png" alt="shot"/> <img src="art.svg" alt="diagram"/> <img src="notes.txt" alt="not an image"/>', //5
    '</p>', //6
    '', //7
    'First paragraph', //8
    'continues here, see [the adder](../src/add.ts#L3-L4).', //9
    '', //10
    '<script>window.__pwned = 1</script>', //11
    '<a href="javascript:alert(1)" onclick="window.__pwned = 2">bad</a>', //12
    '', //13
    '- one', //14
    '- two', //15
    '',
  ].join('\n');

  function MdView({ formatted = true, onAsk, open }: { formatted?: boolean; onAsk?: (a: Anchor, q: string) => void; open?: (t: unknown) => void }) {
    const scroller = createRef<HTMLDivElement>();
    const surface = createRef<HTMLDivElement>();
    const links = { resolve: (t: { path: string }) => (t.path === 'src/add.ts' ? t : null), open: open ?? (() => {}) } as never;
    return (
      <CodeLinksContext.Provider value={links}>
        <div ref={scroller}>
          <div ref={surface}>
            <CodeView repoId={RID} path="docs/README.md" file={{ text: MD }} flash={null} formatted={formatted} scrollerRef={scroller} />
            {onAsk && <SelectionPopover surfaceRef={surface} onDraft={() => {}} onAsk={onAsk} />}
          </div>
        </div>
      </CodeLinksContext.Provider>
    );
  }
  const md = () => host.querySelector<HTMLElement>('[data-md-text]')!;

  it('renders headings, HTML layout and images; scripts, handlers and unsafe links are gone', () => {
    mount(<MdView />);
    expect(md().querySelector('h1')?.textContent).toBe('Demo');
    expect(md().querySelector('p[align="center"]')).not.toBeNull();
    const imgs = Array.from(md().querySelectorAll('img')).map((i) => i.getAttribute('src'));
    const raw = (p: string) => `/api/repos/${encodeURIComponent(RID)}/raw?path=${encodeURIComponent(p)}`;
    expect(imgs).toEqual(['https://example.com/logo.png', raw('docs/assets/shot.png'), raw('docs/art.svg')]);
    expect(md().querySelector('.md-alt')?.textContent).toBe('not an image');
    expect(md().querySelector('script')).toBeNull();
    expect(md().innerHTML).not.toMatch(/onclick|javascript:/);
    expect(host.querySelector('.code-line')).toBeNull();
  });

  it('a relative link opens the file in the code view', () => {
    const open = vi.fn();
    mount(<MdView open={open} />);
    const a = Array.from(md().querySelectorAll('a')).find((x) => x.textContent === 'the adder')!;
    act(() => { a.click(); });
    expect(open).toHaveBeenCalledWith({ path: 'src/add.ts', start: 3, end: 4 });
  });

  it('blocks carry their source lines; pins find them by line', () => {
    mount(<MdView />);
    const p = Array.from(md().querySelectorAll('p')).find((x) => x.textContent?.startsWith('First'))!;
    expect([p.dataset.ls, p.dataset.le]).toEqual(['8', '9']);
    const a: CodeAnchor = { kind: 'code', repoId: RID, path: 'docs/README.md', startLine: 15, endLine: 15, exact: '- two', prefix: '', suffix: '' };
    expect(hostFor(host, a)).toBe(md());
    const r = rangeForLines(md(), 15, 15)!;
    expect(r.toString()).toBe('two');
  });

  it('a selection asks with a code anchor on the source lines of the blocks it touches', () => {
    const onAsk = vi.fn();
    mount(<MdView onAsk={onAsk} />);
    vi.useFakeTimers();
    const p = Array.from(md().querySelectorAll('p')).find((x) => x.textContent?.startsWith('First'))!;
    const t = p.firstChild as Text;
    const r = document.createRange();
    r.setStart(t, 0);
    r.setEnd(t, 5);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(r);
    act(() => { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); vi.runAllTimers(); });
    const ta = host.querySelector<HTMLTextAreaElement>('form.ask textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'Why?');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const a = onAsk.mock.calls[0][0] as CodeAnchor;
    expect(a).toMatchObject({ kind: 'code', repoId: RID, path: 'docs/README.md', startLine: 8, endLine: 9 });
    expect(a.exact).toBe('First paragraph\ncontinues here, see [the adder](../src/add.ts#L3-L4).');
    // The same anchor is found in the source view.
    act(() => root!.render(<MdView formatted={false} />));
    const code = host.querySelector<HTMLElement>('[data-code-text]')!;
    expect(resolveAnchor(plainText(code), a)).not.toBeNull();
  });

  it('with formatted off, it is numbered source lines', () => {
    mount(<MdView formatted={false} />);
    expect(host.querySelector('[data-md-text]')).toBeNull();
    expect(lines()).toHaveLength(15);
  });

  it('formatted does not apply to other files', () => {
    mount(<CodeView repoId={RID} path="src/add.ts" file={{ text: TS }} flash={null} formatted scrollerRef={createRef()} />);
    expect(host.querySelector('[data-md-text]')).toBeNull();
    expect(lines()).toHaveLength(5);
  });
});
