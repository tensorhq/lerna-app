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
let reposResponse: () => Promise<Response>;
const fetchMock = vi.fn();

const jsonRes = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => {
  push.mockReset();
  postSSE.mockReset();
  fetchMock.mockReset();
  reposResponse = () => jsonRes({ id: 'a__b@abc123def456' });
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/lessons') return jsonRes([]);
    if (url === '/api/books') return jsonRes({ books: [{ id: 'b1', title: 'Physics', isJournal: false }], lastBookId: 'b1' });
    if (url === '/api/repos') return reposResponse();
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

const reposCalls = () => fetchMock.mock.calls.filter((c) => c[0] === '/api/repos');

describe('start screen: Read a repo', () => {
  it('switches into repo mode and back', async () => {
    await mount();
    await act(async () => { toggle('Read a repo').click(); });
    expect(input().placeholder).toBe('https://github.com/owner/repo');
    expect(input().getAttribute('aria-label')).toBe('GitHub repo');
    expect(submit().textContent).toBe('Read repo');
    await act(async () => { toggle('Learn a topic instead').click(); });
    expect(submit().textContent).toBe('Start lesson');
  });

  it('topic mode: a GitHub link clones the repo, then starts the lesson', async () => {
    let release!: (r: Response) => void;
    reposResponse = () => new Promise((res) => { release = res; });
    await mount();
    await type('https://github.com/a/b');
    await send();
    expect(submit().textContent).toBe('Cloning the repo…');
    expect(JSON.parse(reposCalls()[0][1].body)).toEqual({ ref: 'https://github.com/a/b' });
    await act(async () => { release(new Response(JSON.stringify({ id: 'a__b@abc123def456' }), { status: 200 })); });
    expect(postSSE.mock.calls[0][0]).toBe('/api/lessons');
    expect(postSSE.mock.calls[0][1]).toEqual({ repoId: 'a__b@abc123def456', subpath: '', ref: null, bookId: 'b1' });
    expect(push).toHaveBeenCalledWith('/lessons/L1');
  });

  it('sends the subpath and ref the clone step returned along with the repo id', async () => {
    reposResponse = async () => new Response(JSON.stringify({ id: 'a__b@abc123def456', subpath: 'docs/x', ref: 'v2' }), { status: 200 });
    await mount();
    await type('https://github.com/a/b/tree/v2/docs/x');
    await send();
    expect(postSSE.mock.calls[0][1]).toMatchObject({ repoId: 'a__b@abc123def456', subpath: 'docs/x', ref: 'v2' });
  });

  it('topic mode: a bare owner/repo stays a topic', async () => {
    await mount();
    await type('a/b');
    await send();
    expect(reposCalls()).toHaveLength(0);
    expect(postSSE.mock.calls[0][1]).toEqual({ topic: 'a/b', bookId: 'b1' });
  });

  it('repo mode: a bare owner/repo is sent with bare: true', async () => {
    await mount();
    await act(async () => { toggle('Read a repo').click(); });
    await type('a/b');
    await send();
    expect(JSON.parse(reposCalls()[0][1].body)).toEqual({ ref: 'a/b', bare: true });
    expect(postSSE.mock.calls[0][1]).toMatchObject({ repoId: 'a__b@abc123def456' });
  });

  it('repo mode: unparseable input shows a message and makes no request', async () => {
    await mount();
    await act(async () => { toggle('Read a repo').click(); });
    await type('hello there');
    await send();
    expect(host.textContent).toContain('That doesn’t look like a GitHub repo link.');
    expect(reposCalls()).toHaveLength(0);
    expect(postSSE).not.toHaveBeenCalled();
  });

  it('a 400 from /api/repos shows its message in the alert and the form is usable again', async () => {
    reposResponse = () => jsonRes({ error: 'That repo is too large.', code: 'too_large' }, 400);
    await mount();
    await type('https://github.com/a/b');
    await send();
    expect(host.querySelector('.folder-error')!.textContent).toContain('That repo is too large.');
    expect(postSSE).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(false);
    expect(submit().textContent).toBe('Start lesson');
  });
});
