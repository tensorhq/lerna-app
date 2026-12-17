import type { RunOpts } from './args';
import type { ClaudeRunner } from './runner';
import type { ClaudeEvent, Denial } from './stream';

/**
 * Runs `o`; if the resumed/forked session is gone (error session_missing before any text),
 * discards what that attempt buffered and reruns fresh with rebuildPrompt() prepended.
 * The caller stores the new sessionId from the `done` event.
 */
export async function* runWithSession(
  runner: ClaudeRunner,
  o: Omit<RunOpts, 'resume'> & { resume: string | null },
  rebuildPrompt: () => string,
  signal?: AbortSignal,
): AsyncIterable<ClaudeEvent> {
  const { resume, ...rest } = o;
  const first: RunOpts = resume ? { ...rest, resume } : rest;
  let buffered: ClaudeEvent[] = [];
  let streaming = false;
  for await (const e of runner.run(first, signal)) {
    if (streaming) { yield e; continue; }
    if (e.type === 'error' && e.error === 'session_missing' && resume) {
      const { fork: _fork, ...fresh } = rest;
      yield* runner.run({ ...fresh, prompt: rebuildPrompt() + o.prompt }, signal);
      return;
    }
    if (e.type === 'session') { buffered.push(e); continue; }
    streaming = true;
    yield* buffered; buffered = [];
    yield e;
  }
  yield* buffered;
}

/**
 * Passes `source` through, minus its `file_changed` events: their paths go into `into` (each once, in
 * order), which the caller stores with the reply when the run is done.
 */
export async function* collectChanges(source: AsyncIterable<ClaudeEvent>, into: string[]): AsyncIterable<ClaudeEvent> {
  for await (const e of source) {
    if (e.type === 'file_changed') { if (!into.includes(e.path)) into.push(e.path); continue; }
    yield e;
  }
}

/**
 * Passes `source` through, minus its `denied` events: their refused reads go into `into` (in order,
 * repeats kept), which a lesson turn filters and puts on its final event as paths.
 */
export async function* collectDenied(source: AsyncIterable<ClaudeEvent>, into: Denial[]): AsyncIterable<ClaudeEvent> {
  for await (const e of source) {
    if (e.type === 'denied') { into.push(...e.denials); continue; }
    yield e;
  }
}
