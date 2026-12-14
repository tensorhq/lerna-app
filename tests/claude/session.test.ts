import { describe, it, expect } from 'vitest';
import { runWithSession } from '@/lib/claude/session';
import { createFakeRunner } from '@/lib/claude/runner';
import type { ClaudeEvent } from '@/lib/claude/stream';
import type { RunOpts } from '@/lib/claude/args';

async function collect(it: AsyncIterable<ClaudeEvent>) { const o: ClaudeEvent[] = []; for await (const e of it) o.push(e); return o; }
const missing: ClaudeEvent = { type: 'error', error: 'session_missing', message: 'x' };
const done: ClaudeEvent = { type: 'done', sessionId: 's2', text: 'ok' };

describe('runWithSession', () => {
  it('resumes when the session exists', async () => {
    const seen: RunOpts[] = [];
    const r = createFakeRunner((o) => { seen.push(o); return [done]; });
    const ev = await collect(runWithSession(r, { prompt: 'hi', resume: 's1', tools: 'none' }, () => 'REBUILD '));
    expect(seen).toHaveLength(1);
    expect(seen[0].resume).toBe('s1');
    expect(ev).toEqual([done]);
  });
  it('rebuilds when the session is missing', async () => {
    const seen: RunOpts[] = [];
    const r = createFakeRunner((o) => { seen.push(o);
      return o.resume ? [{ type: 'session', sessionId: 'stray' }, missing] : [done]; });
    const ev = await collect(runWithSession(r, { prompt: 'hi', resume: 's1', fork: true, appendSystemPrompt: 'SYS', model: 'm', tools: 'web' }, () => 'REBUILD '));
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ prompt: 'REBUILD hi', appendSystemPrompt: 'SYS', model: 'm', tools: 'web' });
    expect(ev).toEqual([done]);
  });
  it('passes other errors through', async () => {
    const err: ClaudeEvent = { type: 'error', error: 'logged_out', message: 'x' };
    const r = createFakeRunner(() => [err]);
    expect(await collect(runWithSession(r, { prompt: 'hi', resume: 's1', tools: 'none' }, () => 'R'))).toEqual([err]);
  });
});
