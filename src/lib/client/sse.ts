import type { ClaudeErrorKind } from '@/lib/claude/stream';

export type StreamError = { error: ClaudeErrorKind | 'busy' | 'http'; message: string; status?: number };

export type SSEHandlers = {
  onMeta?: (data: Record<string, string>) => void;
  onText?: (delta: string) => void;
  /** `denied`: paths Lerna tried to open and was refused (lesson turns; empty otherwise). */
  onDone?: (text: string, done: { denied: string[] }) => void;
  onError?: (e: StreamError) => void;
};

/** Parse complete SSE frames out of `buf`; returns the unparsed remainder. */
export function parseFrames(buf: string, emit: (event: string, data: unknown) => void): string {
  let i: number;
  while ((i = buf.indexOf('\n\n')) !== -1) {
    const frame = buf.slice(0, i);
    buf = buf.slice(i + 2);
    let event = 'message';
    const data: string[] = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (!data.length) continue;
    try { emit(event, JSON.parse(data.join('\n'))); } catch { /* ignore malformed frame */ }
  }
  return buf;
}

/**
 * POST JSON and read the SSE response into callbacks. Resolves when the stream ends. Exactly one of
 * onDone / onError fires, unless the caller aborts via `signal`.
 */
export async function postSSE(url: string, body: unknown, h: SSEHandlers, signal?: AbortSignal): Promise<void> {
  let finished = false;
  const fail = (e: StreamError) => { if (!finished) { finished = true; h.onError?.(e); } };
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) return;
    return fail({ error: 'failed', message: String(err) });
  }
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    return fail({ error: res.status === 409 ? 'busy' : 'http', status: res.status, message: text || res.statusText });
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const emit = (event: string, data: any) => {
    if (finished) return;
    if (event === 'meta') h.onMeta?.(data);
    else if (event === 'text') h.onText?.(String(data?.delta ?? ''));
    else if (event === 'done') {
      finished = true;
      const denied = Array.isArray(data?.denied) ? data.denied.filter((p: unknown): p is string => typeof p === 'string') : [];
      h.onDone?.(String(data?.text ?? ''), { denied });
    }
    else if (event === 'error') fail({ error: data?.error ?? 'failed', message: String(data?.message ?? '') });
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf = parseFrames(buf + dec.decode(value, { stream: true }), emit);
    }
    parseFrames(buf + dec.decode() + '\n\n', emit);
  } catch (err) {
    if (signal?.aborted) return;
    return fail({ error: 'failed', message: String(err) });
  }
  if (!signal?.aborted) fail({ error: 'failed', message: 'The stream ended unexpectedly' });
}
