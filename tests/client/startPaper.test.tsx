// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
const postSSE = vi.fn();
vi.mock('@/lib/client/sse', () => ({ postSSE: (...a: unknown[]) => postSSE(...a) }));

import { HomeView } from '@/components/HomeView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
let host: HTMLElement;
let papersResponse: () => Promise<Response>;
const fetchMock = vi.fn();

const jsonRes = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => {
  push.mockReset();
  postSSE.mockReset();
  fetchMock.mockReset();
  papersResponse = () => jsonRes({ id: 'p1' });
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/lessons') return jsonRes([]);
    if (url === '/api/books') return jsonRes({ books: [{ id: 'b1', title: 'Physics', isJournal: false }], lastBookId: 'b1' });
    if (url === '/api/papers') return papersResponse();
    return jsonRes({});
  });
  vi.stubGlobal('fetch', fetchMock);
  postSSE.mockImplementation(async (_u: string, _b: unknown, h: { onMeta?: (m: Record<string, string>) => void }) => { h.onMeta?.({ lessonId: 'L1' }); });
});

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  const r = createRoot(host);
  roots.push(r);
  await act(async () => { r.render(<HomeView />); });
}
afterEach(() => { roots.forEach((r) => act(() => r.unmount())); roots = []; host?.remove(); vi.unstubAllGlobals(); });

const input = () => host.querySelector('form.start input') as HTMLInputElement;
const submit = () => host.querySelector('form.start button[type=submit]') as HTMLButtonElement;
const toggle = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement;
const type = (v: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), v);
  input().dispatchEvent(new Event('input', { bubbles: true }));
});
const send = () => act(async () => { submit().form!.requestSubmit(); });
const papersCalls = () => fetchMock.mock.calls.filter((c) => c[0] === '/api/papers');

describe('start screen: Read a paper', () => {
  it('toggles into paper mode and back', async () => {
    await mount();
    await act(async () => { toggle('Read a paper').click(); });
    expect(input().placeholder).toBe('https://arxiv.org/abs/1706.03762 or drop a PDF');
    expect(input().getAttribute('aria-label')).toBe('arXiv paper');
    expect(submit().textContent).toBe('Read paper');
    expect(toggle('Read a paper')).toBeUndefined();
    await act(async () => { toggle('Learn a topic instead').click(); });
    expect(input().getAttribute('aria-label')).toBe('Lesson topic');
    expect(submit().textContent).toBe('Start lesson');
  });

  it('Tab fills the paper placeholder', async () => {
    await mount();
    await act(async () => { toggle('Read a paper').click(); });
    await act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); });
    expect(input().value).toBe('https://arxiv.org/abs/1706.03762');
  });

  it('fetches the paper, then starts the lesson and navigates', async () => {
    let release!: (r: Response) => void;
    papersResponse = () => new Promise((res) => { release = res; });
    await mount();
    await act(async () => { toggle('Read a paper').click(); });
    await type('1706.03762');
    await send();
    expect(submit().textContent).toBe('Fetching the paper…');
    const call = papersCalls()[0];
    expect(JSON.parse(call[1].body)).toEqual({ ref: '1706.03762' });
    expect(call[1].headers['Content-Type']).toBe('application/json');
    await act(async () => { release(new Response(JSON.stringify({ id: 'p1' }), { status: 200 })); });
    expect(postSSE).toHaveBeenCalledTimes(1);
    expect(postSSE.mock.calls[0][0]).toBe('/api/lessons');
    expect(postSSE.mock.calls[0][1]).toEqual({ paperId: 'p1', bookId: 'b1' });
    expect(push).toHaveBeenCalledWith('/lessons/L1');
  });

  it('topic mode: an arXiv URL takes the paper path', async () => {
    await mount();
    await type('https://arxiv.org/abs/1706.03762');
    await send();
    expect(JSON.parse(papersCalls()[0][1].body)).toEqual({ ref: 'https://arxiv.org/abs/1706.03762' });
    expect(postSSE.mock.calls[0][1]).toMatchObject({ paperId: 'p1' });
  });

  it('topic mode: a bare id takes the paper path', async () => {
    await mount();
    await type('1706.03762');
    await send();
    expect(papersCalls()).toHaveLength(1);
  });

  it('topic mode: ordinary text stays a topic', async () => {
    await mount();
    await type('Teach me attention');
    await send();
    expect(papersCalls()).toHaveLength(0);
    expect(postSSE.mock.calls[0][1]).toEqual({ topic: 'Teach me attention', bookId: 'b1' });
  });

  it('invalid input in paper mode shows a message and makes no request', async () => {
    await mount();
    await act(async () => { toggle('Read a paper').click(); });
    await type('hello there');
    await send();
    expect(host.textContent).toContain('That doesn’t look like an arXiv link or ID.');
    expect(papersCalls()).toHaveLength(0);
    expect(postSSE).not.toHaveBeenCalled();
  });

  it('a non-JSON error with no status text falls back to a generic banner message', async () => {
    papersResponse = () => Promise.resolve(new Response('<html>bad gateway</html>', { status: 502, statusText: '' }));
    await mount();
    await act(async () => { toggle('Read a paper').click(); });
    await type('1706.03762');
    await send();
    expect(host.querySelector('.banner')!.textContent).toContain('Could not fetch the paper.');
  });

  it('a /api/papers error shows in the banner and the form is usable again', async () => {
    papersResponse = () => jsonRes({ error: 'arXiv is not reachable right now.', code: 'upstream' }, 502);
    await mount();
    await act(async () => { toggle('Read a paper').click(); });
    await type('1706.03762');
    await send();
    expect(host.querySelector('.banner')!.textContent).toContain('arXiv is not reachable right now.');
    expect(postSSE).not.toHaveBeenCalled();
    expect(input().disabled).toBe(false);
    expect(submit().textContent).toBe('Read paper');
    expect(submit().disabled).toBe(false);
  });
});

const pdf = (name = 'paper.pdf', size?: number) => {
  const f = new File(['%PDF-1.4 hi'], name, { type: name.endsWith('.pdf') ? 'application/pdf' : 'text/plain' });
  if (size !== undefined) Object.defineProperty(f, 'size', { value: size });
  return f;
};
const drop = (files: File[]) => act(async () => {
  const e = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files, items: [] } });
  host.querySelector('form.start')!.dispatchEvent(e);
  await new Promise((r) => setTimeout(r, 50)); // FileReader
});

describe('start screen: a PDF starts a paper lesson', () => {
  it('a dropped PDF posts an upload, then starts the lesson', async () => {
    await mount();
    await drop([pdf('attention.pdf')]);
    const body = JSON.parse(papersCalls()[0][1].body);
    expect(body.upload.name).toBe('attention.pdf');
    expect(atob(body.upload.data)).toBe('%PDF-1.4 hi');
    expect(postSSE.mock.calls[0][1]).toEqual({ paperId: 'p1', bookId: 'b1' });
    expect(push).toHaveBeenCalledWith('/lessons/L1');
  });

  it('shows Opening the paper… while the PDF uploads', async () => {
    let release!: (r: Response) => void;
    papersResponse = () => new Promise((res) => { release = res; });
    await mount();
    await drop([pdf()]);
    expect(submit().textContent).toBe('Opening the paper…');
    await act(async () => { release(new Response(JSON.stringify({ id: 'p1' }), { status: 200 })); });
    expect(push).toHaveBeenCalledWith('/lessons/L1');
  });

  it('outlines the box while a file is dragged over it', async () => {
    await mount();
    const form = host.querySelector('form.start')!;
    await act(async () => {
      const e = new Event('dragover', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'] } });
      form.dispatchEvent(e);
    });
    expect(form.classList.contains('dragging')).toBe(true);
    expect(host.textContent).toContain('Read this paper');
  });

  it('a typed path posts the path (any mode)', async () => {
    await mount();
    await type('/Users/me/paper.pdf');
    await send();
    expect(JSON.parse(papersCalls()[0][1].body)).toEqual({ path: '/Users/me/paper.pdf' });
    expect(postSSE.mock.calls[0][1]).toMatchObject({ paperId: 'p1' });
  });

  it('a dropped non-PDF shows That isn’t a PDF. and makes no request', async () => {
    await mount();
    await drop([pdf('notes.txt')]);
    expect(host.textContent).toContain('That isn\'t a PDF.');
    expect(papersCalls()).toHaveLength(0);
  });

  it('several files: the first PDF is used', async () => {
    await mount();
    await drop([pdf('a.txt'), pdf('b.pdf'), pdf('c.pdf')]);
    expect(JSON.parse(papersCalls()[0][1].body).upload.name).toBe('b.pdf');
  });

  it('a PDF over 50 MB is refused before reading', async () => {
    await mount();
    await drop([pdf('big.pdf', 52_428_801)]);
    expect(host.textContent).toContain('That PDF is over 50 MB, too large to open.');
    expect(papersCalls()).toHaveLength(0);
  });

  it('a server refusal shows where arXiv errors show', async () => {
    papersResponse = () => jsonRes({ error: 'That isn\'t a PDF.', code: 'bad-ref' }, 400);
    await mount();
    await drop([pdf()]);
    expect(host.querySelector('.banner')!.textContent).toContain('That isn\'t a PDF.');
    expect(postSSE).not.toHaveBeenCalled();
    expect(input().disabled).toBe(false);
  });
});
