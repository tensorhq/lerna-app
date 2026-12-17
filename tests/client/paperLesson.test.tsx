// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, forwardRef, useEffect, useImperativeHandle } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { LessonState } from '@/components/useLesson';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const reveal = vi.fn();
// The real viewer needs pdf.js and layout; a stand-in renders one text layer and lays out at once.
vi.mock('@/components/paper/PaperView', () => ({
  PaperView: forwardRef(function PaperView({ paperId, onLayout }: { paperId: string; onLayout: (k: string) => void }, ref) {
    useImperativeHandle(ref, () => ({ reveal }));
    useEffect(() => { onLayout(`${paperId}:1000:1`); }, [paperId, onLayout]);
    return (
      <div className="paper-view">
        <div className="paper-pages">
          <section className="paper-page" data-paper-page={1}>
            <div className="textLayer" data-paper-text="" data-paper-id={paperId} data-page={1}><span>We replace the softmax with a kernel.</span></div>
          </section>
        </div>
      </div>
    );
  }),
}));

const { PaperLesson } = await import('@/components/paper/PaperLesson');

const lesson = { id: 'L1', title: 'Attention', outline: [], currentStep: 0, claudeSessionId: null, createdAt: 0, updatedAt: 0, bookId: 'b', positionInBook: 0 };
const paper = { id: '1706.03762v7', arxivId: '1706.03762', version: 7, title: 'Attention', authors: [], published: '', abstract: '', url: 'https://arxiv.org/abs/1706.03762v7', hasSource: false, pages: 1, fetchedAt: 0 };
const msg = (id: string, content: string, seq: number) => ({ id, lessonId: 'L1', seq, role: 'teacher' as const, content, sentContent: null, segments: null, changedFiles: null, createdAt: seq });

function state(over: Partial<LessonState['data'] & object> = {}): LessonState {
  return {
    data: {
      lesson, book: null, paper, busy: false, folders: [],
      messages: [msg('m1', 'Read [the abstract](paper:"we replace the softmax") first.', 1), msg('m2', 'Now [§9](paper:"nowhere at all").', 2)],
      sideQuestions: [
        { id: 's1', lessonId: 'L1', anchor: { messageId: 'm1', exact: 'Read', prefix: '', suffix: ' the abstract' }, question: 'Why read it?', state: 'open', status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt: 1, stepId: null },
        { id: 's2', lessonId: 'L1', anchor: { messageId: 'm2', exact: 'Now', prefix: '', suffix: '' }, question: 'Folded one', state: 'collapsed', status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt: 2, stepId: null },
      ],
      sideTurns: {}, cells: [], view: null,
      ...over,
    },
    notFound: false, turn: null, sideStreams: {}, error: null,
    moveToBook: vi.fn(), saveFolders: vi.fn(), dismissError: vi.fn(),
    addFiles: vi.fn(async () => []), removeFile: vi.fn(), checkPaths: vi.fn(async () => []), deniedPaths: [], dismissDenied: vi.fn(),
    sendTurn: vi.fn(async () => true), retryTurn: vi.fn(), ask: vi.fn(async () => null), followUp: vi.fn(),
    setPinState: vi.fn(async () => {}), saveOutline: vi.fn(), refresh: vi.fn(),
  } as unknown as LessonState;
}

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView = vi.fn();
  const rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };
  Range.prototype.getClientRects = function () { return [] as unknown as DOMRectList; };
  Range.prototype.getBoundingClientRect = function () { return rect as DOMRect; };
  reveal.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).startsWith('/api/papers/')) return new Response(JSON.stringify({ paper, pages: ['Abstract\nWe replace the softmax with a kernel.\n'] }));
    if (String(url) === '/api/books') return new Response('[]');
    return new Response('{}');
  }));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
async function mount(L: LessonState) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<PaperLesson id="L1" L={L} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const ANSWER = 'It says [§1](paper:"we replace the softmax").';

describe('PaperLesson', () => {
  it('pin answers link into the paper: in the gutter, inline under a reply, and while streaming', async () => {
    const sq = (id: string, anchor: object, createdAt: number) => ({ id, lessonId: 'L1', anchor, question: 'Q?', state: 'open', status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt, stepId: null });
    const turns = (sid: string) => [
      { id: `${sid}-u`, sideQuestionId: sid, seq: 0, role: 'user', content: 'Q?', changedFiles: null },
      { id: `${sid}-a`, sideQuestionId: sid, seq: 1, role: 'assistant', content: ANSWER, changedFiles: null },
    ];
    const L = state({
      sideQuestions: [
        sq('p1', { kind: 'paper', paperId: paper.id, page: 1, exact: 'softmax', prefix: 'We replace the ', suffix: ' with' }, 1),
        sq('s1', { messageId: 'm1', exact: 'Read', prefix: '', suffix: ' the abstract' }, 2),
        { ...sq('s3', { messageId: 'm2', exact: 'Now', prefix: '', suffix: '' }, 3), status: 'answering' },
      ] as never,
      sideTurns: { p1: turns('p1'), s1: turns('s1') } as never,
    });
    (L as { sideStreams: unknown }).sideStreams = { s3: { text: ANSWER } };
    await mount(L);
    for (const sel of ['aside.gutter [data-pin-id="p1"]', '.inline-pins [data-pin-id="s1"]', '.inline-pins [data-pin-id="s3"]']) {
      const pin = host.querySelector(sel)!;
      const a = pin.querySelector('.pin-answer a.paper-ref');
      expect(a?.textContent, sel).toBe('§1');
      expect(pin.textContent).not.toContain('paper:');
    }
    act(() => { host.querySelector<HTMLAnchorElement>('aside.gutter a.paper-ref')!.click(); });
    expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ page: 1, quote: 'we replace the softmax' }));
  });

  it('lays out the PDF and Lerna\'s column (no pin gutter without pins on the paper)', async () => {
    await mount(state());
    const grid = host.querySelector('.paper-lesson')!;
    expect(grid.querySelector('.paper-scroller .paper-surface .textLayer[data-paper-text]')).not.toBeNull();
    expect(grid.querySelector('.paper-scroller .paper-surface aside.gutter')).toBeNull();
    expect(grid.querySelector('.paper-coach [data-message-id="m1"]')).not.toBeNull();
    expect(grid.querySelector('.paper-coach .composer')).not.toBeNull();
    expect(host.textContent).not.toMatch(/teacher|coach/i);
  });

  it('links into the paper once its pages load; a link not in the paper is plain text', async () => {
    await mount(state());
    const a = host.querySelector<HTMLAnchorElement>('[data-message-id="m1"] a.paper-ref')!;
    expect(a.textContent).toBe('the abstract');
    act(() => { a.click(); });
    expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ page: 1, quote: 'we replace the softmax' }));
    const m2 = host.querySelector('[data-message-id="m2"]')!;
    expect(m2.querySelector('a')).toBeNull();
    expect(m2.textContent).toContain('§9');
  });

  it('pins on replies sit under their reply: open expanded, collapsed folded', async () => {
    const L = state();
    await mount(L);
    const open = host.querySelector('[data-message-id="m1"] ~ .inline-pins [data-pin-id="s1"]')!;
    expect(open.querySelector('.pin-card')?.textContent).toContain('Why read it?');
    const folded = host.querySelector('[data-pin-id="s2"]')!;
    expect(folded.querySelector('.pin-card')).toBeNull();
    act(() => { folded.querySelector('button')!.click(); });
    expect(L.setPinState).toHaveBeenCalledWith('s2', 'open');
    // No paper pins: the gutter beside the PDF holds none of them.
    expect(host.querySelector('aside.gutter [data-pin-id]')).toBeNull();
  });

  it('the drawer button reads Lerna / Hide Lerna', async () => {
    await mount(state());
    const b = host.querySelector<HTMLButtonElement>('button.lerna-toggle')!;
    expect(b.textContent).toBe('Lerna');
    act(() => { b.click(); });
    expect(b.textContent).toBe('Hide Lerna');
    expect(host.querySelector('.paper-coach')!.classList.contains('is-open')).toBe(true);
  });

  it('a paper pin goes in the gutter, not under a reply', async () => {
    const L = state({
      sideQuestions: [{ id: 'p1', lessonId: 'L1', anchor: { kind: 'paper', paperId: paper.id, page: 1, exact: 'softmax', prefix: 'We replace the ', suffix: ' with' }, question: 'What kernel?', state: 'open', status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt: 1, stepId: 's' }],
    });
    await mount(L);
    expect(host.querySelector('aside.gutter [data-pin-id="p1"]')).not.toBeNull();
    expect(host.querySelector('.inline-pins')).toBeNull();
  });

  it('the pin gutter takes room only while the paper has open pins', async () => {
    const pin = (state: 'open' | 'collapsed') => [{ id: 'p1', lessonId: 'L1', anchor: { kind: 'paper', paperId: paper.id, page: 1, exact: 'softmax', prefix: 'We replace the ', suffix: ' with' }, question: 'What kernel?', state, status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt: 1, stepId: 's' }] as never;
    await mount(state({ sideQuestions: [] }));
    expect(host.querySelector('.paper-surface')!.classList.contains('has-pins')).toBe(false);
    expect(host.querySelector('aside.gutter')).toBeNull();
    await mount(state({ sideQuestions: pin('collapsed') }));
    expect(host.querySelector('aside.gutter')).toBeNull();
    await mount(state({ sideQuestions: pin('open') }));
    const surface = host.querySelector<HTMLElement>('.paper-surface')!;
    expect(surface.classList.contains('has-pins')).toBe(true);
    expect(surface.style.gridTemplateColumns).toContain('260px');
    expect(host.querySelector('aside.gutter [data-pin-id="p1"]')).not.toBeNull();
  });

  it('a toolbar above the PDF holds the page and zoom controls', async () => {
    await mount(state());
    const bar = host.querySelector('.paper-main > .paper-toolbar')!;
    expect(bar).not.toBeNull();
    expect(bar.nextElementSibling?.classList.contains('paper-scroller')).toBe(true);
    for (const l of ['Previous page', 'Next page', 'Zoom out', 'Fit to width', 'Zoom in']) expect(bar.querySelector(`[aria-label="${l}"]`)).not.toBeNull();
    expect(host.querySelector('.paper-scroller [aria-label="Zoom in"]')).toBeNull();
  });
});
