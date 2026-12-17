// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, forwardRef, useEffect, useImperativeHandle } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The page reads the lesson id from the route: switching lessons is a new id.
let routeId = 'L1';
vi.mock('next/navigation', () => ({ useParams: () => ({ id: routeId }), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/useHealthGate', () => ({ useHealthGate: () => true }));
// The real viewer needs pdf.js and layout; a stand-in lays out at once.
vi.mock('@/components/paper/PaperView', () => ({
  PaperView: forwardRef(function PaperView({ paperId, onLayout }: { paperId: string; onLayout: (k: string) => void }, ref) {
    useImperativeHandle(ref, () => ({ reveal: () => {} }));
    useEffect(() => { onLayout(`${paperId}:1000:1`); }, [paperId, onLayout]);
    return <div className="paper-view" />;
  }),
}));

const { default: LessonPage } = await import('@/app/lessons/[id]/page');

const paper = { id: 'p1', arxivId: '1706.03762', version: 7, title: 'Attention', authors: [], published: '', abstract: '', url: '', hasSource: false, pages: 1, fetchedAt: 0 };
const lessonData = (id: string) => ({
  lesson: { id, title: 'Attention', outline: [], currentStep: 0, claudeSessionId: null, createdAt: 0, updatedAt: 0, bookId: 'b', positionInBook: 0 },
  book: null, paper, busy: false, folders: [], files: [],
  messages: [{ id: `m-${id}`, lessonId: id, seq: 1, role: 'teacher', content: 'Hello.', sentContent: null, segments: null, changedFiles: null, createdAt: 1 }],
  sideQuestions: [], sideTurns: {}, cells: [], view: null,
});
const calls: string[] = [];

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView = vi.fn();
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
    const url = String(u);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const m = url.match(/^\/api\/lessons\/(\w+)(\/.*)?$/);
    if (m && !m[2]) return new Response(JSON.stringify(lessonData(m[1])));
    if (m?.[2] === '/files/check') return new Response(JSON.stringify({ ask: [{ path: '~/a.txt', kind: 'file' }] }));
    if (url.startsWith('/api/papers/')) return new Response(JSON.stringify({ paper, pages: ['Abstract'] }));
    if (url === '/api/books') return new Response(JSON.stringify({ books: [], lastBookId: 'b' }));
    return new Response('{}');
  }));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
async function open(id: string) {
  routeId = id;
  await act(async () => { root!.render(<LessonPage />); });
  await flush();
}
const textarea = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message to Lerna"]')!;

describe('a held message in a paper lesson, through the lesson page', () => {
  it('is back in the composer after leaving and returning (the lesson loads first)', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await open('L1');
    expect(host.querySelector('.paper-coach')).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), 'Read ~/a.txt');
      textarea().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { host.querySelector<HTMLFormElement>('form.composer')!.requestSubmit(); });
    await flush();
    expect(host.querySelector('.access-bar')?.textContent).toContain('Let Lerna read ~/a.txt?');
    await open('L2');
    expect(textarea().value).toBe('');
    await open('L1');
    expect(textarea().value).toBe('Read ~/a.txt');
    expect(calls.some((c) => c.endsWith('/turn'))).toBe(false);
  });
});
