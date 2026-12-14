export function toSSE(events: AsyncIterable<{ type: string }>, meta?: object): Response {
  const enc = new TextEncoder();
  const frame = (type: string, data: unknown) => enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  const it = events[Symbol.asyncIterator]();
  let started = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!started) {
          started = true;
          if (meta) { controller.enqueue(frame('meta', meta)); return; }
        }
        const r = await it.next();
        if (r.done) controller.close();
        else controller.enqueue(frame(r.value.type, r.value));
      } catch (err) {
        controller.enqueue(frame('error', { type: 'error', error: 'failed', message: String(err) }));
        controller.close();
      }
    },
    async cancel() { await it.return?.(); },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' },
  });
}
