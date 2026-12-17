// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LernaColumn } from '@/components/LernaColumn';
import { BookMenu } from '@/components/BookPicker';
import { useLesson } from '@/components/useLesson';
import type { LessonFile } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lesson = (id: string) => ({ id, title: 'Attention', outline: [], currentStep: 0, claudeSessionId: null, createdAt: 0, updatedAt: 0, bookId: 'b', positionInBook: 0 });
const reply = { id: 'm1', lessonId: 'L1', seq: 1, role: 'teacher' as const, content: 'Hello.', sentContent: null, segments: null, changedFiles: null, createdAt: 1 };
const file = (name: string, size: number): LessonFile => ({ name, size, kind: 'pdf', sha256: 'x', sourcePath: null, addedAt: 1, machines: [] });

const frame = (t: string, d: unknown) => `event: ${t}\ndata: ${JSON.stringify(d)}\n\n`;

type Call = { url: string; method: string; body: unknown; headers: Record<string, string> };
let calls: Call[];
/** What the server answers: the path check, the files POST, the turn's denied paths. */
let server: {
  ask: { path: string; kind: 'file' | 'folder' }[];
  addErrors: { path: string; error: string }[];
  denied: string[];
  files: LessonFile[];
  /** Holds the files POST open until resolved. */
  addGate: Promise<void> | null;
};

function route(url: string, init?: RequestInit): Promise<Response> | Response {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ url, method, body, headers: (init?.headers ?? {}) as Record<string, string> });
  const m = url.match(/^\/api\/lessons\/(\w+)(\/.*)?$/);
  if (url === '/api/books') return new Response(JSON.stringify({ books: [], lastBookId: 'b' }));
  if (!m) return new Response('{}');
  const [, id, rest = ''] = m;
  if (rest === '' && method === 'GET') {
    return new Response(JSON.stringify({
      lesson: lesson(id), book: null, paper: null, busy: false, folders: [], files: server.files,
      messages: [{ ...reply, lessonId: id }], sideQuestions: [], sideTurns: {}, cells: [], view: null,
    }));
  }
  if (rest === '/files/check') return new Response(JSON.stringify({ ask: server.ask }));
  if (rest === '/files' && method === 'POST') {
    const added = [...(body.paths ?? []).map((p: string) => file(p.split('/').at(-1)!, 10)),
      ...(body.uploads ?? []).map((u: { name: string }) => file(u.name, 10))];
    const answer = () => new Response(JSON.stringify({ files: [...server.files, ...added], folders: [], errors: server.addErrors }));
    return server.addGate ? server.addGate.then(answer) : answer();
  }
  if (rest.startsWith('/files?name=') && method === 'DELETE') {
    const name = decodeURIComponent(rest.slice('/files?name='.length));
    return new Response(JSON.stringify({ files: server.files.filter((f) => f.name !== name) }));
  }
  if (rest === '/turn') return new Response(frame('done', { text: 'Sure.', denied: server.denied }));
  return new Response('{}');
}

function Lesson({ id }: { id: string }) {
  const L = useLesson(id);
  if (!L.data) return null;
  return (
    <>
      <BookMenu lessonId={id} book={null} onMove={async () => {}} folders={L.data.folders} foldersBusy={false} onFoldersChange={L.saveFolders}
        files={L.data.files} onRemoveFile={L.removeFile} />
      <LernaColumn L={L} drawer={false} mode="lesson" pins={[]} closed={[]} numbers={{}} hovered={null} setHovered={() => {}}
        focusId={null} setFocusId={() => {}} paintFallback={false} onAsk={() => {}} onReopen={() => {}} hint="" />
    </>
  );
}

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView = vi.fn();
  calls = [];
  server = { ask: [], addErrors: [], denied: [], files: [], addGate: null };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => route(String(url), init)));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
async function mount(id = 'L1') {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Lesson key={id} id={id} />); });
  await flush();
}
async function show(id: string) {
  await act(async () => { root!.render(<Lesson key={id} id={id} />); });
  await flush();
}
const textarea = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message to Lerna"]')!;
async function send(text: string) {
  await act(async () => {
    const ta = textarea();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, text);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { host.querySelector<HTMLFormElement>('form.composer')!.requestSubmit(); });
  await flush();
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);
async function click(label: string) {
  const b = button(label);
  if (!b) throw new Error(`no button ${label}`);
  await act(async () => { b.click(); });
  await flush();
}
const turns = () => calls.filter((c) => c.url === '/api/lessons/L1/turn');
const posts = () => calls.filter((c) => c.url === '/api/lessons/L1/files' && c.method === 'POST');

describe('paths in a message', () => {
  it('sends at once when nothing needs asking', async () => {
    await mount();
    await send('What is attention?');
    expect(calls.find((c) => c.url === '/api/lessons/L1/files/check')?.body).toEqual({ text: 'What is attention?' });
    expect(turns().map((c) => c.body)).toEqual([{ text: 'What is attention?' }]);
  });

  it('the path check gives up after 25 s: nothing is asked and the message sends', async () => {
    await mount();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/files/check')) {
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError'))));
      }
      return route(String(url), init);
    });
    const ac = new AbortController();
    timeout.mockReturnValue(ac.signal);
    await act(async () => {
      const ta = textarea();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'Look at /srv/x');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { host.querySelector<HTMLFormElement>('form.composer')!.requestSubmit(); });
    await flush();
    expect(timeout).toHaveBeenCalledWith(25_000);
    expect(turns()).toHaveLength(0);
    await act(async () => { ac.abort(); });
    await flush();
    expect(turns().map((c) => c.body)).toEqual([{ text: 'Look at /srv/x' }]);
    expect(host.querySelector('.access-bar')).toBeNull();
    timeout.mockRestore();
  });

  it('holds the message behind the bar and sends only after a choice', async () => {
    server.ask = [{ path: '~/Desktop/model.py', kind: 'file' }];
    await mount();
    await send('Look at ~/Desktop/model.py');
    expect(host.querySelector('.access-bar')?.textContent).toContain('Let Lerna read ~/Desktop/model.py?');
    expect(button('Allow')).toBeTruthy();
    expect(turns()).toHaveLength(0);
    expect(textarea().disabled).toBe(true);
    await click('Send without');
    expect(posts()).toHaveLength(0);
    expect(turns().map((c) => c.body)).toEqual([{ text: 'Look at ~/Desktop/model.py' }]);
    expect(host.querySelector('.access-bar')).toBeNull();
  });

  it('Allow posts the paths, then sends the held message', async () => {
    server.ask = [{ path: '~/a.txt', kind: 'file' }, { path: '/data/set', kind: 'folder' }];
    await mount();
    await send('Compare ~/a.txt with /data/set');
    expect(host.querySelector('.access-bar')?.textContent).toContain('Let Lerna read these?');
    expect([...host.querySelectorAll('.access-bar li')].map((li) => li.textContent)).toEqual(['~/a.txt', '/data/set']);
    await click('Allow all');
    expect(posts().map((c) => c.body)).toEqual([{ paths: ['~/a.txt', '/data/set'] }]);
    expect(turns().map((c) => c.body)).toEqual([{ text: 'Compare ~/a.txt with /data/set' }]);
  });

  it('shows per-path errors for 6 s, then sends', async () => {
    server.ask = [{ path: '/big.bin', kind: 'file' }];
    server.addErrors = [{ path: '/big.bin', error: "Lerna can't read this kind of file: /big.bin" }];
    await mount();
    await send('See /big.bin');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { button('Allow')!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(host.querySelector('.access-bar')?.textContent).toContain("Lerna can't read this kind of file: /big.bin");
    await act(async () => { await vi.advanceTimersByTimeAsync(5800); });
    expect(turns()).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    vi.useRealTimers();
    await flush();
    expect(turns().map((c) => c.body)).toEqual([{ text: 'See /big.bin' }]);
  });

  it('Esc puts the held message back into the composer unsent', async () => {
    server.ask = [{ path: '~/a.txt', kind: 'file' }];
    await mount();
    await send('Read ~/a.txt');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await flush();
    expect(host.querySelector('.access-bar')).toBeNull();
    expect(textarea().value).toBe('Read ~/a.txt');
    expect(textarea().disabled).toBe(false);
    expect(turns()).toHaveLength(0);
  });

  it('the held message is restored into the composer when the bar is dismissed by switching lessons', async () => {
    server.ask = [{ path: '~/a.txt', kind: 'file' }];
    await mount('L1');
    await send('Read ~/a.txt');
    expect(host.querySelector('.access-bar')).toBeTruthy();
    await show('L2');
    expect(host.querySelector('.access-bar')).toBeNull();
    expect(textarea().value).toBe('');
    await show('L1');
    expect(textarea().value).toBe('Read ~/a.txt');
    expect(host.querySelector('.access-bar')).toBeNull();
    expect(calls.filter((c) => c.url.endsWith('/turn'))).toHaveLength(0);
  });
});

describe('paths Lerna tried to open', () => {
  it('asks after the turn (never for /, home or above), Allow adds them, nothing is resent', async () => {
    server.denied = ['/Users/me/notes/x.md', '/', '/Users/me', '/Users', '/srv/data'];
    await mount();
    await send('Go on');
    const bar = host.querySelector('.access-bar');
    expect(bar?.textContent).toContain('Lerna tried to open these. Allow them?');
    expect([...bar!.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['/Users/me/notes/x.md', '/srv/data']);
    await click('Allow all');
    expect(posts().map((c) => c.body)).toEqual([{ paths: ['/Users/me/notes/x.md', '/srv/data'] }]);
    expect(turns()).toHaveLength(1);
    expect(host.querySelector('.access-bar')).toBeNull();
  });

  it('one path: Allow it? with Not now, which dismisses the bar for this turn', async () => {
    server.denied = ['/srv/data/a.csv'];
    await mount();
    await send('Go on');
    expect(host.querySelector('.access-bar')?.textContent).toContain('Lerna tried to open /srv/data/a.csv. Allow it?');
    await click('Not now');
    expect(host.querySelector('.access-bar')).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it('offers and Allow sends at most 20 paths (the most one add takes)', async () => {
    server.denied = Array.from({ length: 25 }, (_, i) => `/srv/d${i}`);
    await mount();
    await send('Go on');
    expect(host.querySelectorAll('.access-bar li')).toHaveLength(20);
    await click('Allow all');
    expect(posts().map((c) => c.body)).toEqual([{ paths: server.denied.slice(0, 20) }]);
  });

  it('shows no bar when only the disk or home was tried', async () => {
    server.denied = ['/', '/home/me'];
    await mount();
    await send('Go on');
    expect(host.querySelector('.access-bar')).toBeNull();
  });
});

function dropEvent(type: string, files: File[], dirs: boolean[] = files.map(() => false)) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', {
    value: {
      types: ['Files'], files, dropEffect: 'none',
      items: files.map((_, i) => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: dirs[i] }) })),
    },
  });
  return ev;
}

describe('dropping files on Lerna’s column', () => {
  it('shows the outline while dragging, then posts each file as base64 with a chip until done', async () => {
    let open!: () => void;
    server.addGate = new Promise((r) => { open = r; });
    await mount();
    const zone = host.querySelector('.paper-coach')!;
    const f = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    await act(async () => { zone.dispatchEvent(dropEvent('dragenter', [f])); });
    expect(host.textContent).toContain('Add to this lesson');
    await act(async () => { zone.dispatchEvent(dropEvent('drop', [f])); });
    await flush();
    expect(host.textContent).not.toContain('Add to this lesson');
    expect(host.querySelector('.drop-status')?.textContent).toContain('Adding notes.txt…');
    expect(posts().map((c) => c.body)).toEqual([{ uploads: [{ name: 'notes.txt', data: btoa('hello') }] }]);
    await act(async () => { open(); });
    await flush();
    expect(host.textContent).not.toContain('Adding notes.txt…');
  });

  it('shows the server’s refusal per file and refuses folders', async () => {
    server.addErrors = [{ path: 'a.exe', error: "Lerna can't read this kind of file: a.exe" }];
    await mount();
    const zone = host.querySelector('.paper-coach')!;
    const files = [new File(['x'], 'a.exe'), new File([], 'Project')];
    await act(async () => { zone.dispatchEvent(dropEvent('drop', files, [false, true])); });
    await flush();
    expect(posts().map((c) => (c.body as { uploads: { name: string }[] }).uploads.map((u) => u.name))).toEqual([['a.exe']]);
    const status = host.querySelector('.drop-status')!.textContent;
    expect(status).toContain("Lerna can't read this kind of file: a.exe");
    expect(status).toContain("Folders can't be dropped: attach one from the folder menu.");
  });
});

describe('dropping a file over the size limit', () => {
  it('is refused with the server\u2019s words, never read and never posted', async () => {
    await mount();
    const zone = host.querySelector('.paper-coach')!;
    const big = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 });
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL');
    await act(async () => { zone.dispatchEvent(dropEvent('drop', [big])); });
    await flush();
    expect(read).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(0);
    expect(host.querySelector('.drop-status')?.textContent).toContain('Too large (over 20 MB): huge.pdf');
    read.mockRestore();
  });
});

describe('the folder menu’s files list', () => {
  it('lists name and size under Files you added; Remove deletes the lesson’s copy', async () => {
    server.files = [file('slides.pdf', 2.4 * 1024 * 1024), file('fig.png', 820 * 1024)];
    await mount();
    await act(async () => { host.querySelector<HTMLButtonElement>('.book-trigger')!.click(); });
    await flush();
    const list = host.querySelector('.files-list')!;
    expect(list.textContent).toContain('Files you added');
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['slides.pdf2.4 MBRemove', 'fig.png820 KBRemove']);
    await act(async () => { list.querySelector('li button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    const del = calls.find((c) => c.method === 'DELETE')!;
    expect(del.url).toBe('/api/lessons/L1/files?name=slides.pdf');
    expect(del.headers['Content-Type']).toBe('application/json');
    expect([...host.querySelectorAll('.files-list li')].map((li) => li.querySelector('.file-name')!.textContent)).toEqual(['fig.png']);
  });
});
