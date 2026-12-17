import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseFrames, postSSE } from '@/lib/client/sse';

const frame = (t: string, d: unknown) => `event: ${t}\ndata: ${JSON.stringify(d)}\n\n`;
function respond(chunks: string[], status = 200) {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); },
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
}
afterEach(() => { vi.unstubAllGlobals(); });

describe('parseFrames', () => {
  it('emits complete frames and returns the rest', () => {
    const got: [string, unknown][] = [];
    const rest = parseFrames(frame('text', { delta: 'a' }) + 'event: te', (e, d) => got.push([e, d]));
    expect(got).toEqual([['text', { delta: 'a' }]]);
    expect(rest).toBe('event: te');
  });
});

describe('postSSE', () => {
  it('delivers meta, text and done across split chunks', async () => {
    const all = frame('meta', { lessonId: 'L' }) + frame('text', { delta: 'he' }) + frame('text', { delta: 'y' }) + frame('done', { text: 'hey' });
    respond([all.slice(0, 7), all.slice(7, 50), all.slice(50)]);
    const ev: string[] = [];
    await postSSE('/x', {}, {
      onMeta: (m) => ev.push('meta:' + m.lessonId), onText: (d) => ev.push('text:' + d),
      onDone: (t) => ev.push('done:' + t), onError: (e) => ev.push('err:' + e.error),
    });
    expect(ev).toEqual(['meta:L', 'text:he', 'text:y', 'done:hey']);
  });
  it('reports error events with their kind', async () => {
    respond([frame('error', { type: 'error', error: 'logged_out', message: 'x' })]);
    const errs: string[] = [];
    await postSSE('/x', {}, { onError: (e) => errs.push(e.error) });
    expect(errs).toEqual(['logged_out']);
  });
  it('maps 409 to busy and a truncated stream to failed', async () => {
    respond(['{"error":"busy"}'], 409);
    const errs: string[] = [];
    await postSSE('/x', {}, { onError: (e) => errs.push(e.error) });
    respond([frame('text', { delta: 'a' })]);
    await postSSE('/x', {}, { onError: (e) => errs.push(e.error) });
    expect(errs).toEqual(['busy', 'failed']);
  });
  it('passes the done event\'s denied paths (strings only; none when absent)', async () => {
    const got: string[][] = [];
    respond([frame('done', { text: 'ok', denied: ['/a/b.txt', 3, '/c'] })]);
    await postSSE('/x', {}, { onDone: (_t, d) => got.push(d.denied) });
    respond([frame('done', { text: 'ok' })]);
    await postSSE('/x', {}, { onDone: (_t, d) => got.push(d.denied) });
    expect(got).toEqual([['/a/b.txt', '/c'], []]);
  });
});
