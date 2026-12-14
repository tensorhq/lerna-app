import type { RunOutput } from './types';

export const MAX_TEXT = 200_000;
export const MAX_IMAGES = 10;
/** Base64 characters: one image, and all the images of one run (they go into SQLite and every lesson GET). */
export const MAX_IMAGE_CHARS = 2_000_000;
export const MAX_IMAGE_TOTAL = 8_000_000;

/** Runner events use `ev`; this turns an exec event into a RunOutput (null for anything else). */
export function toOutput(ev: Record<string, unknown>): RunOutput | null {
  const s = (k: string) => String(ev[k] ?? '');
  switch (ev.ev) {
    case 'stdout': return { type: 'stdout', text: s('text') };
    case 'stderr': return { type: 'stderr', text: s('text') };
    case 'value': return { type: 'value', text: s('text') };
    case 'image': return { type: 'image', png: s('png') };
    case 'error': return { type: 'error', ename: s('ename'), evalue: s('evalue'), traceback: s('traceback') };
    case 'truncated': return { type: 'truncated' };
    default: return null;
  }
}

/**
 * Re-applies the runner's limits (defense in depth): 200 000 characters of stdout/stderr and 10 images per run,
 * and caps image size (2 000 000 base64 characters each, 8 000 000 per run): an image past a cap is dropped.
 * One `truncated` at most. `add` returns what may be relayed (and stored) for one output.
 */
export function createCaps() {
  let used = 0;
  let images = 0;
  let imageChars = 0;
  let truncated = false;
  const trunc = (): RunOutput[] => (truncated ? [] : (truncated = true, [{ type: 'truncated' }]));
  return {
    add(o: RunOutput): RunOutput[] {
      if (o.type === 'truncated') return trunc();
      if (o.type === 'image') {
        if (images >= MAX_IMAGES || o.png.length > MAX_IMAGE_CHARS || imageChars + o.png.length > MAX_IMAGE_TOTAL) return trunc();
        images++;
        imageChars += o.png.length;
        return [o];
      }
      if (o.type === 'stdout' || o.type === 'stderr') {
        const room = MAX_TEXT - used;
        const piece = room > 0 ? o.text.slice(0, room) : '';
        used += piece.length;
        const out: RunOutput[] = piece ? [{ ...o, text: piece }] : [];
        return piece.length < o.text.length ? [...out, ...trunc()] : out;
      }
      return [o];
    },
  };
}

/**
 * A buffered event channel: the producer pushes whether or not anyone reads (so a run goes on when the
 * HTTP client leaves, like `detach`); each iteration replays everything so far, then live events.
 */
export function createChannel<T>() {
  const buffer: T[] = [];
  let ended = false;
  const waiters = new Set<() => void>();
  const notify = () => { for (const w of [...waiters]) w(); waiters.clear(); };
  return {
    push(e: T) { if (!ended) { buffer.push(e); notify(); } },
    end() { ended = true; notify(); },
    iterable: {
      async *[Symbol.asyncIterator]() {
        let i = 0;
        for (;;) {
          while (i < buffer.length) yield buffer[i++];
          if (ended) return;
          await new Promise<void>((r) => { if (i < buffer.length || ended) r(); else waiters.add(r); });
        }
      },
    } as AsyncIterable<T>,
  };
}
