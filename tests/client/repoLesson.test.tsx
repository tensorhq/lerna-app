// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { LessonState } from '@/components/useLesson';
import type { CodeAnchor } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'L1' }), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/useHealthGate', () => ({ useHealthGate: () => true }));

const { RepoLesson } = await import('@/components/repo/RepoLesson');
const { FindBar } = await import('@/components/FindBar');
const { default: LessonPage } = await import('@/app/lessons/[id]/page');

const RID = 'acme__demo@0123456789ab';
const lesson = { id: 'L1', title: 'acme/demo', outline: [], currentStep: 0, claudeSessionId: null, createdAt: 0, updatedAt: 0, bookId: 'b', positionInBook: 0 };
const repo = { id: RID, machine: 'local', owner: 'acme', name: 'demo', ref: null, sha: '0123456789abcdef', subpath: 'src', dir: '/x', description: '', language: 'TypeScript', defaultBranch: 'main', sizeKb: 1, url: 'https://github.com/acme/demo', clonedAt: 0, available: true };
const msg = (id: string, content: string, seq: number) => ({ id, lessonId: 'L1', seq, role: 'teacher' as const, content, sentContent: null, segments: null, changedFiles: null, createdAt: seq });
const sq = (id: string, anchor: object, state = 'open', createdAt = 1) => ({ id, lessonId: 'L1', anchor, question: `Q ${id}?`, state, status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt, stepId: null });

const FILES: Record<string, object> = {
  'README.md': { text: '# Demo\n' },
  'src/server.ts': { text: 'import http from "http";\n\nconst port = 8080;\nhttp.createServer((req, res) => {\n  res.end("hello listener");\n}).listen(port);\n' },
  'src/util/math.ts': { text: 'export const one = 1;\n' },
  'assets/logo.png': { notShown: true },
};

function state(over: Partial<LessonState['data'] & object> = {}): LessonState {
  return {
    data: {
      lesson, book: null, paper: null, repo, busy: false, folders: [],
      messages: [
        msg('m1', 'Start at [server.ts:3-4](code:src/server.ts#L3-L4), then [math](code:src/util/math.ts).', 1),
        msg('m2', 'See [the end](code:src/server.ts#L40-L41) and [gone](code:src/nope.ts).', 2),
      ],
      sideQuestions: [], sideTurns: {}, cells: [], view: null,
      ...over,
    },
    notFound: false, turn: null, sideStreams: {}, error: null,
    moveToBook: vi.fn(), saveFolders: vi.fn(), dismissError: vi.fn(),
    addFiles: vi.fn(async () => []), removeFile: vi.fn(), checkPaths: vi.fn(async () => []), deniedPaths: [], dismissDenied: vi.fn(),
    sendTurn: vi.fn(async () => true), retryTurn: vi.fn(), ask: vi.fn(async () => 'sNew'), followUp: vi.fn(),
    setPinState: vi.fn(async () => {}), saveOutline: vi.fn(), refresh: vi.fn(),
  } as unknown as LessonState;
}

let root: Root | null = null;
let host: HTMLElement;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollBy = vi.fn();
  window.scrollBy = vi.fn() as never;
  const rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };
  Range.prototype.getClientRects = function () { return [] as unknown as DOMRectList; };
  Range.prototype.getBoundingClientRect = function () { return rect as DOMRect; };
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x');
    if (url.pathname === `/api/repos/${encodeURIComponent(RID)}/tree`) return new Response(JSON.stringify({ files: Object.keys(FILES) }));
    if (url.pathname === `/api/repos/${encodeURIComponent(RID)}/file`) {
      const f = FILES[url.searchParams.get('path') ?? ''];
      return f ? new Response(JSON.stringify(f)) : new Response('{"error":"x"}', { status: 400 });
    }
    if (url.pathname === '/api/lessons/L1' && !init?.method) {
      return new Response(JSON.stringify(state().data));
    }
    if (url.pathname === '/api/books') return new Response('[]');
    return new Response('{}');
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  await settle();
}
const fileCalls = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/file?'));
const treeButton = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('.file-tree button')).find((b) => b.textContent?.trim() === name)!;
const lineTexts = () => Array.from(host.querySelectorAll('.code-line')).map((l) => l.textContent);

describe('RepoLesson', () => {
  it('a lesson with a repo opens the repo layout', async () => {
    await mount(<LessonPage />);
    expect(host.querySelector('.repo-lesson')).not.toBeNull();
    expect(host.querySelector('.paper-coach [data-message-id="m1"]')).not.toBeNull();
    expect(host.textContent).not.toMatch(/teacher|coach/i);
  });

  it('the tree opens at the subpath; clicking a file loads it and shows its lines', async () => {
    await mount(<RepoLesson id="L1" L={state()} />);
    // Expanded at src (the subpath), folders collapse and expand.
    expect(treeButton('server.ts')).toBeDefined();
    expect(treeButton('math.ts')).toBeUndefined();
    await act(async () => { treeButton('util').click(); });
    expect(treeButton('math.ts')).toBeDefined();
    await act(async () => { treeButton('util').click(); });
    expect(treeButton('math.ts')).toBeUndefined();
    // README at the root opens by default when nothing was open before.
    expect(host.querySelector('.repo-toolbar')!.textContent).toContain('README.md');
    await act(async () => { treeButton('server.ts').click(); });
    await settle();
    expect(fileCalls()).toContain(`/api/repos/${encodeURIComponent(RID)}/file?path=${encodeURIComponent('src/server.ts')}`);
    expect(lineTexts()[2]).toBe('const port = 8080;\n');
    expect(host.querySelector('.repo-toolbar')!.textContent).toContain('src/server.ts');
    expect(treeButton('server.ts').getAttribute('aria-current')).toBe('true');
  });

  it('a file list that fails to load says so, and Try again lists the files', async () => {
    const ok = fetchMock.getMockImplementation() as (input: string, init?: RequestInit) => Promise<Response>;
    let failures = 1;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (String(input).endsWith('/tree') && failures-- > 0) return new Response('{"error":"The clone is busy."}', { status: 500 });
      return ok(input, init);
    });
    await mount(<RepoLesson id="L1" L={state()} />);
    const alert = host.querySelector('.repo-files [role="alert"]')!;
    expect(alert.textContent).toContain('Couldn’t list the files in this repo. The clone is busy.');
    await act(async () => { alert.querySelector('button')!.click(); });
    await settle();
    expect(host.querySelector('.repo-files [role="alert"]')).toBeNull();
    expect(treeButton('server.ts')).toBeDefined();
    expect(host.querySelector('[data-message-id="m1"] a.code-ref')).not.toBeNull();
  });

  it('a file that is not shown says so', async () => {
    await mount(<RepoLesson id="L1" L={state()} />);
    await act(async () => { treeButton('assets').click(); });
    await act(async () => { treeButton('logo.png').click(); });
    await settle();
    expect(host.querySelector('.code-view')!.textContent).toContain("This file isn't shown (binary or larger than 1 MB).");
  });

  it('a code: link opens its file and flashes the lines; unknown paths are plain text', async () => {
    await mount(<RepoLesson id="L1" L={state()} />);
    const a = host.querySelector<HTMLAnchorElement>('[data-message-id="m1"] a.code-ref')!;
    expect(a.textContent).toBe('server.ts:3-4');
    await act(async () => { a.click(); });
    await settle();
    expect(lineTexts()[2]).toBe('const port = 8080;\n');
    const f = host.querySelector<HTMLElement>('.code-flash')!;
    expect([f.dataset.start, f.dataset.end]).toEqual(['3', '4']);
    const m2 = host.querySelector('[data-message-id="m2"]')!;
    expect(Array.from(m2.querySelectorAll('a')).map((x) => x.textContent)).not.toContain('gone');
    expect(m2.textContent).toContain('gone');
  });

  it('a link past the file’s last line is plain text once the file is known, and opens without a flash', async () => {
    await mount(<RepoLesson id="L1" L={state()} />);
    const m2 = () => host.querySelector('[data-message-id="m2"]')!;
    // Not loaded yet: the path is in the repo, so it is a link.
    const end = m2().querySelector<HTMLAnchorElement>('a.code-ref')!;
    expect(end.textContent).toBe('the end');
    await act(async () => { end.click(); });
    await settle();
    expect(host.querySelector('.repo-toolbar')!.textContent).toContain('src/server.ts');
    expect(host.querySelector('.code-flash')).toBeNull();
    // The file has 6 lines: lines 40–41 are past its end.
    expect(m2().querySelector('a')).toBeNull();
    expect(m2().textContent).toContain('the end');
  });

  it('selecting inside lines 3–4 asks with a CodeAnchor on lines 3–4', async () => {
    const L = state();
    await mount(<RepoLesson id="L1" L={L} />);
    await act(async () => { treeButton('server.ts').click(); });
    await settle();
    vi.useFakeTimers();
    const ls = host.querySelectorAll('.code-line');
    const start = document.createTreeWalker(ls[2], 4).nextNode() as Text;
    const endWalker = document.createTreeWalker(ls[3], 4);
    let end = endWalker.nextNode() as Text;
    while (end && !end.data.trim()) end = endWalker.nextNode() as Text;
    const r = document.createRange();
    r.setStart(start, 1);
    r.setEnd(end, 2);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(r);
    act(() => { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); vi.runAllTimers(); });
    const ta = host.querySelector<HTMLTextAreaElement>('.code-surface form.ask textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'What port?');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const [anchor, q] = (L.ask as ReturnType<typeof vi.fn>).mock.calls[0] as [CodeAnchor, string];
    expect(q).toBe('What port?');
    expect(anchor).toMatchObject({ kind: 'code', repoId: RID, path: 'src/server.ts', startLine: 3, endLine: 4 });
    expect(anchor.exact).toBe('const port = 8080;\nhttp.createServer((req, res) => {');
  });

  it('the pin gutter appears only when the open file has open pins; code pins never sit in Lerna’s column', async () => {
    const pin = sq('c1', { kind: 'code', repoId: RID, path: 'src/server.ts', startLine: 3, endLine: 3, exact: 'const port = 8080;', prefix: '', suffix: '' });
    await mount(<RepoLesson id="L1" L={state({ sideQuestions: [pin] as never })} />);
    // README is open: no pins on it.
    expect(host.querySelector('.code-surface')!.classList.contains('has-pins')).toBe(false);
    expect(host.querySelector('aside.gutter')).toBeNull();
    expect(host.querySelector('.paper-coach [data-pin-id="c1"]')).toBeNull();
    await act(async () => { treeButton('server.ts').click(); });
    await settle();
    expect(host.querySelector('.code-surface')!.classList.contains('has-pins')).toBe(true);
    expect(host.querySelector('aside.gutter [data-pin-id="c1"]')).not.toBeNull();
    expect(host.querySelector('.paper-coach [data-pin-id="c1"]')).toBeNull();
  });

  it('pins on other files are listed with the file name; choosing one opens that file and the pin', async () => {
    const pin = sq('c1', { kind: 'code', repoId: RID, path: 'src/server.ts', startLine: 3, endLine: 3, exact: 'const port = 8080;', prefix: '', suffix: '' });
    const L = state({ sideQuestions: [pin] as never });
    await mount(<RepoLesson id="L1" L={L} />);
    // README is open; the pin lives on server.ts and would otherwise be nowhere.
    const toggle = host.querySelector<HTMLButtonElement>('.hidden-toggle')!;
    expect(toggle).not.toBeNull();
    await act(async () => { toggle.click(); });
    const item = host.querySelector('[data-elsewhere-id="c1"]')!;
    expect(item.textContent).toContain('server.ts');
    expect(item.textContent).toContain('Q c1?');
    await act(async () => { item.querySelector('button')!.click(); });
    await settle();
    expect(L.setPinState).toHaveBeenCalledWith('c1', 'open');
    expect(host.querySelector('.repo-toolbar')!.textContent).toContain('src/server.ts');
    expect(host.querySelector('aside.gutter [data-pin-id="c1"]')).not.toBeNull();
    // On its own file the pin is no longer listed as elsewhere.
    expect(host.querySelector('[data-elsewhere-id="c1"]')).toBeNull();
  });

  it('pins on Lerna’s replies sit under their reply', async () => {
    const pin = sq('s1', { messageId: 'm1', exact: 'Start', prefix: '', suffix: ' at' });
    await mount(<RepoLesson id="L1" L={state({ sideQuestions: [pin] as never })} />);
    expect(host.querySelector('[data-message-id="m1"] ~ .inline-pins [data-pin-id="s1"]')).not.toBeNull();
  });

  it('⌘F finds text in the open file', async () => {
    const highlights = new Map();
    (globalThis as { CSS: unknown }).CSS = { escape: (v: string) => v, highlights };
    vi.stubGlobal('Highlight', class { priority = 0; constructor(..._r: unknown[]) {} });
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    await mount(<><RepoLesson id="L1" L={state()} /><FindBar /></>);
    await act(async () => { treeButton('server.ts').click(); });
    await settle();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true })); });
    const input = document.querySelector<HTMLInputElement>('.find-bar input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'hello listener');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelector('.find-count')!.textContent).toBe('1/1');
    // Line numbers are not text: "5" is only a line number here.
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '5');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelector('.find-count')!.textContent).toBe('No matches');
    delete (globalThis as { CSS?: unknown }).CSS;
  });

  it('an unavailable repo says where it was cloned; Lerna’s column still works', async () => {
    const L = state({ repo: { ...repo, machine: 'ssh:box.example', available: false } as never });
    await mount(<RepoLesson id="L1" L={L} />);
    expect(host.querySelector('.code-view, .repo-unavailable')!.textContent)
      .toContain('This repo was cloned on box.example. Switch back to read it here.');
    expect(fileCalls()).toEqual([]);
    expect(host.querySelector('.paper-coach .composer')).not.toBeNull();
    expect(host.querySelector('[data-message-id="m1"] a')).toBeNull();
  });

  it('reopens the last open file and saves the file on switching', async () => {
    await mount(<RepoLesson id="L1" L={state({ view: { messageId: null, offset: 0, mode: 'lesson', seenMessageId: null, paperPage: null, paperOffset: 0, repoPath: 'src/util/math.ts', repoLine: 1, updatedAt: 1 } })} />);
    expect(host.querySelector('.repo-toolbar')!.textContent).toContain('src/util/math.ts');
    expect(lineTexts()).toEqual(['export const one = 1;\n']);
    expect(treeButton('math.ts').getAttribute('aria-current')).toBe('true');
    vi.useFakeTimers();
    await act(async () => { treeButton('server.ts').click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    const puts = fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'PUT' && String(c[0]) === '/api/lessons/L1/view');
    expect(JSON.parse(String((puts.at(-1)![1] as RequestInit).body))).toMatchObject({ repoPath: 'src/server.ts', repoLine: 1 });
  });
});
