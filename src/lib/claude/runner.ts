import type { ChildProcess } from 'node:child_process';
import { buildArgs, type RunOpts } from './args';
import { classifyError, parseLine, type ClaudeEvent } from './stream';
import { onShutdown } from '@/lib/shutdown';
import { childEnv, localTransport, type Transport } from './transport';

export { childEnv };

export interface ClaudeRunner {
  run(o: RunOpts, signal?: AbortSignal): AsyncIterable<ClaudeEvent>;
}

// Live `claude` children of this process (on globalThis: dev HMR may load this module twice). Killed when
// the server exits, so a quit (or Electron dying) doesn't leave runs going on the owner's subscription.
const g = globalThis as unknown as { __lernaChildren?: Set<ChildProcess> };
const children = (g.__lernaChildren ??= new Set());

export function liveChildCount(): number {
  return children.size;
}

export function killChildren(): void {
  for (const c of children) { try { c.kill('SIGTERM'); } catch { /* already gone */ } }
}

/**
 * Runs `claude` through a transport. A string or function is a local binary (as `localTransport`). Calls past
 * `transport.maxConcurrent` wait in a queue (FIFO) for a running one to finish; a queued call that is aborted
 * ends without spawning.
 */
export function createCliRunner(transport: Transport | string | (() => string) = 'claude'): ClaudeRunner {
  const t = typeof transport === 'object' ? transport : localTransport(transport);
  let active = 0;
  const waiting: (() => void)[] = [];
  const release = () => {
    active--;
    const next = waiting.shift();
    if (next) { active++; next(); }
  };
  /** Resolves true with a slot taken, or false if `signal` aborts first. */
  const acquire = (signal?: AbortSignal): Promise<boolean> => {
    if (signal?.aborted) return Promise.resolve(false);
    if (active < t.maxConcurrent) { active++; return Promise.resolve(true); }
    return new Promise((resolve) => {
      const go = () => { signal?.removeEventListener('abort', drop); resolve(true); };
      const drop = () => { const i = waiting.indexOf(go); if (i >= 0) waiting.splice(i, 1); resolve(false); };
      waiting.push(go);
      signal?.addEventListener('abort', drop, { once: true });
    });
  };

  return {
    async *run(o, signal) {
      if (!(await acquire(signal))) {
        yield { type: 'error', error: 'failed', message: 'aborted' };
        return;
      }
      let released = false;
      const done = () => { if (!released) { released = true; release(); } };
      let child: ReturnType<Transport['spawn']>;
      try {
        child = t.spawn(buildArgs(o));
      } catch (e) {
        done();
        yield { type: 'error', error: 'failed', message: (e as Error).message };
        return;
      }
      children.add(child);
      onShutdown(killChildren);
      // The slot is freed when the process is really gone, so there are never more than maxConcurrent.
      child.on('close', () => { children.delete(child); done(); });
      // Prompt on stdin, not argv (Linux caps one argv string at 128 KiB). EPIPE if the child dies early
      // is reported through 'close'/'error' below, so stdin errors are ignored here.
      child.stdin.on('error', () => {});
      child.stdin.end(o.prompt);

      const queue: ClaudeEvent[] = [];
      let wake: (() => void) | null = null;
      let finished = false;
      const push = () => { wake?.(); wake = null; };

      let stderr = '';
      let buf = '';
      let sawError: ClaudeEvent | null = null;
      let sawDone = false;
      let spawnErr: NodeJS.ErrnoException | null = null;
      let aborted = false;

      const edits = new Map<string, string>();
      const feed = (line: string) => {
        for (const e of parseLine(line, edits)) {
          if (e.type === 'error') { if (sawError || sawDone) continue; sawError = e; }
          if (e.type === 'done') { if (sawError || sawDone) continue; sawDone = true; }
          queue.push(e);
        }
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d: string) => {
        buf += d;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) { feed(buf.slice(0, i)); buf = buf.slice(i + 1); }
        push();
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d: string) => { stderr += d; });
      child.on('error', (err) => { children.delete(child); done(); spawnErr = err; finished = true; push(); });
      child.on('close', (code) => {
        if (buf) feed(buf);
        buf = '';
        if (!spawnErr && !sawDone && !sawError) {
          // Blank-line runs collapsed: the ssh helper writes a newline to stderr each second as a heartbeat.
          const msg = stderr.trim().replace(/\n(\s*\n)+/g, '\n') || (aborted ? 'aborted' : `claude exited with code ${code}`);
          queue.push({ type: 'error', error: aborted ? 'failed' : classifyError(msg), message: msg });
        }
        finished = true;
        push();
      });

      const onAbort = () => { aborted = true; child.kill('SIGTERM'); };
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        while (true) {
          while (queue.length) yield queue.shift()!;
          if (finished) break;
          await new Promise<void>((r) => { wake = r; if (queue.length || finished) r(); });
        }
        if (spawnErr) {
          const e = spawnErr as NodeJS.ErrnoException;
          yield { type: 'error', error: e.code === 'ENOENT' ? 'not_installed' : 'failed', message: e.message };
        }
      } finally {
        signal?.removeEventListener('abort', onAbort);
        if (child.exitCode === null && !child.killed) child.kill('SIGTERM');
      }
    },
  };
}

export function createFakeRunner(script: (o: RunOpts) => ClaudeEvent[]): ClaudeRunner {
  return {
    async *run(o) {
      for (const e of script(o)) yield e;
    },
  };
}
