import type { ClaudeEvent } from '@/lib/claude/stream';

/**
 * Consumes `source` immediately, independent of any reader. `onDone` runs (synchronously) before the
 * done event becomes visible; `onFinish` runs when the run ends for any reason. The returned iterable
 * replays everything buffered so far, then live events.
 */
export function detach(
  source: AsyncIterable<ClaudeEvent>,
  onDone: (e: Extract<ClaudeEvent, { type: 'done' }>) => ClaudeEvent,
  onFinish: () => void,
): AsyncIterable<ClaudeEvent> {
  const buffer: ClaudeEvent[] = [];
  let ended = false;
  let wake: (() => void) | undefined;
  const notify = () => { const w = wake; wake = undefined; w?.(); };
  const push = (e: ClaudeEvent) => { buffer.push(e); notify(); };

  (async () => {
    try {
      let terminal = false;
      for await (const e of source) {
        if (terminal) continue;
        if (e.type === 'done') {
          terminal = true;
          try { push(onDone(e)); } catch (err) { push({ type: 'error', error: 'failed', message: String(err) }); }
        } else {
          if (e.type === 'error') terminal = true;
          push(e);
        }
      }
    } catch (err) {
      push({ type: 'error', error: 'failed', message: err instanceof Error ? err.message : String(err) });
    } finally {
      ended = true;
      onFinish();
      notify();
    }
  })();

  return {
    async *[Symbol.asyncIterator]() {
      let i = 0;
      while (true) {
        while (i < buffer.length) yield buffer[i++];
        if (ended) return;
        await new Promise<void>((r) => { wake = r; if (i < buffer.length || ended) r(); });
      }
    },
  };
}
