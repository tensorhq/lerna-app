// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useCodeRuns, type CodeRuns, type LessonCode } from '@/components/useCodeRuns';
import { messageBlocks } from '@/lib/run/blocks';
import { proxyVerdict } from './proxyGuard';
import type { CellView } from '@/lib/run/types';
import type { Message } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frame = (d: { type: string }) => `event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`;
const enc = new TextEncoder();

function msg(id: string, role: 'user' | 'teacher', content: string, seq: number): Message {
  return { id, lessonId: 'L', seq, role, content, sentContent: null, segments: null, changedFiles: null, createdAt: seq };
}

let root: Root | null = null;
function mountHook(cells: CellView[], lesson: LessonCode): { current: CodeRuns } {
  const ref = { current: null as unknown as CodeRuns };
  function Harness() { ref.current = useCodeRuns('L', cells, lesson); return null; }
  const host = document.createElement('div');
  root = createRoot(host);
  act(() => { root!.render(createElement(Harness)); });
  return ref;
}
afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  vi.unstubAllGlobals();
});

const noLesson: LessonCode = { messages: [], sideQuestions: [], sideTurns: {} };
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });

describe('useCodeRuns', () => {
  it('useCodeRuns turns an SSE stream into outputs and installs', async () => {
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const h = mountHook([], noLesson);
    const ref = { kind: 'lesson' as const, messageId: 'm1', index: 0 };

    let result: Promise<unknown>;
    act(() => { result = h.current.run(ref, 'import numpy\nprint(1)'); });
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('/api/lessons/L/run', expect.objectContaining({ method: 'POST' }));
    const sent = JSON.parse((fetchMock.mock.calls.find((c) => c[0] === '/api/lessons/L/run') as unknown as [string, RequestInit])[1].body as string);
    expect(sent).toEqual({ kind: 'lesson', messageId: 'm1', index: 0, code: 'import numpy\nprint(1)' });

    ctl.enqueue(enc.encode(frame({ type: 'preparing', pkgs: ['numpy'] } as never)));
    await flush();
    expect(h.current.live('m1', 0)?.status).toBe('preparing');
    expect(h.current.preparing).toEqual(['numpy']);

    const all = frame({ type: 'installed', pkg: 'numpy', version: '2.1.0' } as never)
      + frame({ type: 'stdout', text: 'stale' } as never)
      + frame({ type: 'retry' })
      + frame({ type: 'stdout', text: '1\n' } as never)
      + frame({ type: 'image', png: 'AAA' } as never);
    ctl.enqueue(enc.encode(all.slice(0, 30)));
    ctl.enqueue(enc.encode(all.slice(30)));
    await flush();
    const live = h.current.live('m1', 0)!;
    expect(live.status).toBe('running');
    expect(live.outputs).toEqual([{ type: 'stdout', text: '1\n' }, { type: 'image', png: 'AAA' }]);
    expect(live.installs.map((i) => [i.pkg, i.version])).toEqual([['numpy', '2.1.0']]);
    expect(h.current.preparing).toEqual([]);

    const installs = [{ pkg: 'numpy', version: '2.1.0', at: 5, reason: 'import' }];
    ctl.enqueue(enc.encode(frame({ type: 'done', status: 'ok', durationMs: 12, installs } as never)));
    ctl.close();
    await flush();
    await expect(result!).resolves.toBe('ok');
    expect(h.current.live('m1', 0)).toBeUndefined();
    const cell = h.current.cell('m1', 0)!;
    expect(cell.status).toBe('ok');
    expect(cell.output).toEqual([{ type: 'stdout', text: '1\n' }, { type: 'image', png: 'AAA' }]);
    expect(cell.installs).toEqual(installs);
    expect(cell.durationMs).toBe(12);
  });

  it('installing after an error hides the first traceback and says it will run again', async () => {
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/env') ? Response.json({ env: null }) : new Response(body, { status: 200 }))));
    const h = mountHook([], noLesson);
    const ref = { kind: 'lesson' as const, messageId: 'm1', index: 0 };
    let result!: Promise<unknown>;
    act(() => { result = h.current.run(ref, 'opt = torch.optim.SGD([], lr=0.1)'); });
    await flush();
    const err = { type: 'error', ename: 'NameError', evalue: "name 'torch' is not defined", traceback: 'Traceback…\nNameError' };
    ctl.enqueue(enc.encode(frame(err)));
    await flush();
    expect(h.current.live('m1', 0)?.outputs).toEqual([err]);
    ctl.enqueue(enc.encode(frame({ type: 'preparing', pkgs: ['torch'], afterError: true } as never)));
    await flush();
    expect(h.current.live('m1', 0)?.outputs).toEqual([]);
    expect(h.current.live('m1', 0)?.settingUp).toEqual(['torch']);
    ctl.enqueue(enc.encode(frame({ type: 'installed', pkg: 'torch', version: '2.15.0' } as never)));
    ctl.enqueue(enc.encode(frame({ type: 'retry' })));
    ctl.enqueue(enc.encode(frame({ type: 'stdout', text: 'ok\n' } as never)));
    await flush();
    expect(h.current.live('m1', 0)?.settingUp).toEqual([]);
    expect(h.current.live('m1', 0)?.outputs).toEqual([{ type: 'stdout', text: 'ok\n' }]);
    ctl.enqueue(enc.encode(frame({ type: 'done', status: 'ok', durationMs: 5, installs: [] } as never)));
    ctl.close();
    await act(async () => { await result; });
    expect(h.current.cell('m1', 0)?.output).toEqual([{ type: 'stdout', text: 'ok\n' }]);
  });

  it('when that install fails, the original traceback comes back with the install error', async () => {
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/env') ? Response.json({ env: null }) : new Response(body, { status: 200 }))));
    const h = mountHook([], noLesson);
    const ref = { kind: 'lesson' as const, messageId: 'm1', index: 0 };
    let result!: Promise<unknown>;
    act(() => { result = h.current.run(ref, 'torch.zeros(1)'); });
    await flush();
    const err = { type: 'error', ename: 'NameError', evalue: "name 'torch' is not defined", traceback: 'Traceback…\nNameError' };
    ctl.enqueue(enc.encode(frame(err)));
    ctl.enqueue(enc.encode(frame({ type: 'preparing', pkgs: ['torch'], afterError: true } as never)));
    ctl.enqueue(enc.encode(frame({ type: 'install_failed', pkg: 'torch', message: 'no wheel for this Python' } as never)));
    await flush();
    expect(h.current.live('m1', 0)?.settingUp).toEqual([]);
    expect(h.current.live('m1', 0)?.outputs).toEqual([err]);
    expect(h.current.live('m1', 0)?.installFailed).toEqual([{ pkg: 'torch', message: 'no wheel for this Python' }]);
    ctl.enqueue(enc.encode(frame({ type: 'done', status: 'error', durationMs: 5, installs: [] } as never)));
    ctl.close();
    await act(async () => { await result; });
    expect(h.current.live('m1', 0)?.outputs).toEqual([err]);
    expect(h.current.live('m1', 0)?.installFailed).toHaveLength(1);
  });

  it('a failed frame ends the run with its message and fix', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      return new Response(frame({ type: 'failed', message: 'uv is not installed on this computer', fix: 'Install uv' } as never), { status: 200 });
    }));
    const h = mountHook([], noLesson);
    let r: unknown;
    await act(async () => { r = await h.current.run({ kind: 'side', messageId: 't1', index: 0 }, 'print(1)'); });
    expect(r).toBe('failed');
    expect(h.current.live('t1', 0)?.failed).toEqual({ message: 'uv is not installed on this computer', fix: 'Install uv' });
  });

  it('runEarlier runs earlier blocks in order and stops at an error', async () => {
    const calls: { messageId: string; index: number; code: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      const b = JSON.parse(init!.body as string);
      calls.push({ messageId: b.messageId, index: b.index, code: b.code });
      const status = b.code === 'b' ? 'error' : 'ok';
      return new Response(frame({ type: 'done', status, durationMs: 1, installs: [] } as never), { status: 200 });
    }));
    const lesson: LessonCode = {
      messages: [
        msg('m1', 'teacher', '```python\na0\n```\n\ntext\n\n```py\nb\n```', 1),
        msg('m2', 'user', '```python\nnot me\n```', 2),
        msg('m3', 'teacher', '```js\nno\n```\n\n```python\nc\n```\n\n```python\nd\n```', 3),
      ],
      sideQuestions: [], sideTurns: {},
    };
    const cells = [{ lessonId: 'L', kind: 'lesson', messageId: 'm1', index: 0, originalHash: 'h', editedCode: 'E',
      lastCode: null, output: null, status: null, durationMs: null, installs: null, ranAt: null, reported: false, currentHash: 'h' }] as CellView[];
    const h = mountHook(cells, lesson);
    await act(async () => { await h.current.runEarlier({ kind: 'lesson', messageId: 'm3', index: 1 }); });
    expect(calls).toEqual([{ messageId: 'm1', index: 0, code: 'E' }, { messageId: 'm1', index: 1, code: 'b' }]);

    // Without the error, it runs every earlier block (and not the ref itself).
    calls.length = 0;
    lesson.messages[0] = msg('m1', 'teacher', '```python\na0\n```', 1);
    const h2 = mountHook([], { ...lesson });
    await act(async () => { await h2.current.runEarlier({ kind: 'lesson', messageId: 'm3', index: 1 }); });
    expect(calls.map((c) => `${c.messageId}#${c.index}`)).toEqual(['m1#0', 'm3#0']);
  });

  it('runEarlier from a side answer runs the lesson up to and including the anchor message', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      const b = JSON.parse(init!.body as string);
      calls.push(`${b.messageId}#${b.index}`);
      return new Response(frame({ type: 'done', status: 'ok', durationMs: 1, installs: [] } as never), { status: 200 });
    }));
    const lesson: LessonCode = {
      messages: [msg('m1', 'teacher', '```python\na\n```\n\n```python\nb\n```', 1), msg('m3', 'teacher', '```python\nc\n```', 3)],
      sideQuestions: [{ id: 's1', lessonId: 'L', anchor: { messageId: 'm1', exact: 'a', prefix: '', suffix: '' }, question: 'q',
        state: 'open', status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt: 1, stepId: null }],
      sideTurns: { s1: [{ id: 't1', sideQuestionId: 's1', seq: 1, role: 'assistant', content: '```python\nz\n```', changedFiles: null }] },
    };
    const h = mountHook([], lesson);
    await act(async () => { await h.current.runEarlier({ kind: 'side', messageId: 't1', index: 0 }); });
    expect(calls).toEqual(['m1#0', 'm1#1']);
  });

  it('a stream failure frame (not a Python error) ends the run as failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      return new Response(frame({ type: 'error', error: 'failed', message: 'boom' } as never), { status: 200 });
    }));
    const h = mountHook([], noLesson);
    let r: unknown;
    await act(async () => { r = await h.current.run({ kind: 'lesson', messageId: 'm1', index: 0 }, 'x'); });
    expect(r).toBe('failed');
    expect(h.current.live('m1', 0)?.failed?.message).toBe('boom');
  });

  it('stop marks a cell left running elsewhere as stopped', async () => {
    const fetchMock = vi.fn(async (url: string) => (url.endsWith('/env') ? Response.json({ env: null }) : Response.json({ ok: true })));
    vi.stubGlobal('fetch', fetchMock);
    const cells = [{ lessonId: 'L', kind: 'lesson', messageId: 'm1', index: 0, originalHash: 'h', editedCode: null,
      lastCode: 'x', output: [], status: 'running', durationMs: null, installs: null, ranAt: 1, reported: false, currentHash: 'h' }] as CellView[];
    const h = mountHook(cells, noLesson);
    await act(async () => { await h.current.stop(); });
    expect(fetchMock).toHaveBeenCalledWith('/api/lessons/L/run/stop', expect.objectContaining({ method: 'POST' }));
    expect(h.current.cell('m1', 0)?.status).toBe('interrupted');
  });

  it.each(['stop', 'restart'] as const)('%s sends a request the real request guard accepts', async (what) => {
    const fetchMock = vi.fn(async (url: string) => (url.endsWith('/env') ? Response.json({ env: null }) : Response.json({ ok: true })));
    vi.stubGlobal('fetch', fetchMock);
    const h = mountHook([], noLesson);
    let msg: unknown;
    await act(async () => { msg = await h.current[what](); });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith(`/run/${what}`)) as unknown as [string, RequestInit];
    expect(proxyVerdict(call[0], call[1])).toBeNull();
    expect(msg).toBeNull();
  });

  it('every mutating request the hook sends passes the proxy guard, and is refused without the JSON content type', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      if (url.endsWith('/run')) return new Response(frame({ type: 'done', status: 'ok', durationMs: 1, installs: [] } as never), { status: 200 });
      if (url.endsWith('/cells')) return Response.json({ cell: { editedCode: 'x' } });
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    const h = mountHook([], noLesson);
    const ref = { kind: 'lesson' as const, messageId: 'm1', index: 0 };
    await act(async () => {
      await h.current.run(ref, 'print(1)');
      await h.current.stop();
      await h.current.restart();
      await h.current.edit(ref, 'x');
    });
    const sent = (fetchMock.mock.calls as unknown as [string, RequestInit | undefined][]).filter(([, init]) => init?.method && init.method !== 'GET');
    expect(sent.map(([u, i]) => `${i!.method} ${u}`).sort()).toEqual([
      'POST /api/lessons/L/run', 'POST /api/lessons/L/run/restart', 'POST /api/lessons/L/run/stop', 'PUT /api/lessons/L/cells',
    ]);
    for (const [url, init] of sent) {
      const { signal: _signal, ...plain } = init!;
      expect(proxyVerdict(url, plain), url).toBeNull();
      expect(proxyVerdict(url, plain, ['content-type']), url).toMatch(/content-type/);
    }
  });

  it('stop and restart report a refusal instead of swallowing it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/env') ? Response.json({ env: null })
      : Response.json({ error: 'forbidden: content-type must be application/json' }, { status: 403 }))));
    const h = mountHook([], noLesson);
    let stopped: unknown, restarted: unknown;
    await act(async () => { stopped = await h.current.stop(); restarted = await h.current.restart(); });
    expect(stopped).toBe("Couldn't stop: forbidden: content-type must be application/json");
    expect(restarted).toBe("Couldn't restart: forbidden: content-type must be application/json");
  });

  it('unmounting mid-runEarlier aborts the stream and starts no further block', async () => {
    const posts: string[] = [];
    const signals: AbortSignal[] = [];
    let finishFirst!: () => void;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      posts.push(JSON.parse(init!.body as string).messageId);
      signals.push(init!.signal!);
      await new Promise<void>((r) => { finishFirst = r; });
      return new Response(frame({ type: 'done', status: 'ok', durationMs: 1, installs: [] } as never), { status: 200 });
    }));
    const lesson: LessonCode = {
      messages: [msg('m1', 'teacher', '```python\na\n```', 1), msg('m2', 'teacher', '```python\nb\n```', 2), msg('m3', 'teacher', '```python\nc\n```', 3)],
      sideQuestions: [], sideTurns: {},
    };
    const h = mountHook([], lesson);
    let p!: Promise<void>;
    act(() => { p = h.current.runEarlier({ kind: 'lesson', messageId: 'm3', index: 0 }); });
    await flush();
    expect(posts).toEqual(['m1']);
    act(() => { root!.unmount(); });
    root = null;
    expect(signals[0].aborted).toBe(true);
    finishFirst();
    await p;
    await flush();
    expect(posts).toEqual(['m1']);
  });

  it("an older stream's late done does not overwrite a newer run of the same block", async () => {
    const ctls: ReadableStreamDefaultController<Uint8Array>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      return new Response(new ReadableStream<Uint8Array>({ start(c) { ctls.push(c); } }), { status: 200 });
    }));
    const h = mountHook([], noLesson);
    const ref = { kind: 'lesson' as const, messageId: 'm1', index: 0 };
    let a!: Promise<unknown>, b!: Promise<unknown>;
    act(() => { a = h.current.run(ref, 'old'); });
    await flush();
    act(() => { b = h.current.run(ref, 'new'); });
    await flush();
    const end = (c: ReadableStreamDefaultController<Uint8Array>, text: string) => {
      c.enqueue(enc.encode(frame({ type: 'stdout', text } as never) + frame({ type: 'done', status: 'ok', durationMs: 1, installs: [] } as never)));
      c.close();
    };
    end(ctls[1], 'new\n');
    await act(async () => { await b; });
    end(ctls[0], 'old\n');
    await act(async () => { await a; });
    expect(h.current.cell('m1', 0)?.output).toEqual([{ type: 'stdout', text: 'new\n' }]);
    expect(h.current.cell('m1', 0)?.lastCode).toBe('new');
  });

  it('runEarlier sends a block as the page shows it (a ~~~ fence is not altered by normalizeMath)', async () => {
    const codes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/env')) return Response.json({ env: null });
      codes.push(JSON.parse(init!.body as string).code);
      return new Response(frame({ type: 'done', status: 'ok', durationMs: 1, installs: [] } as never), { status: 200 });
    }));
    const lesson: LessonCode = {
      messages: [msg('m1', 'teacher', '~~~python\nprint("\\(x\\)")\n~~~', 1), msg('m2', 'teacher', '```python\nz\n```', 2)],
      sideQuestions: [], sideTurns: {},
    };
    const h = mountHook([], lesson);
    await act(async () => { await h.current.runEarlier({ kind: 'lesson', messageId: 'm2', index: 0 }); });
    expect(codes).toEqual([messageBlocks(lesson.messages[0].content)[0].code]);
    expect(codes[0]).toBe('print("\\(x\\)")');
  });
});
