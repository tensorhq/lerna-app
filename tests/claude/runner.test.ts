import { describe, it, expect, beforeEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createCliRunner, createFakeRunner, killChildren, liveChildCount } from '@/lib/claude/runner';
import type { ClaudeEvent } from '@/lib/claude/stream';

const FAKE = path.resolve(__dirname, '../fixtures/fake-claude.mjs');
fs.chmodSync(FAKE, 0o755);

async function collect(it: AsyncIterable<ClaudeEvent>) {
  const out: ClaudeEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const run = (mode: string, bin = FAKE) => {
  process.env.FAKE_CLAUDE_MODE = mode;
  return collect(createCliRunner(bin).run({ prompt: 'hi', tools: 'none' }));
};

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-test-'));
  process.env.LERNA_HOME = home;
});

describe('createCliRunner', () => {
  it('streams session, text, done', async () => {
    const ev = await run('ok');
    expect(ev.map((e) => e.type)).toEqual(['session', 'text', 'text', 'done']);
    expect(ev[3]).toMatchObject({ type: 'done', text: 'Hello world', sessionId: 'sess-1' });
  });
  it('strips ANTHROPIC_API_KEY and AUTH_TOKEN from child env', async () => {
    process.env.ANTHROPIC_API_KEY = 'secret';
    process.env.ANTHROPIC_AUTH_TOKEN = 'secret2';
    const ev = await run('env');
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    const done = ev.find((e) => e.type === 'done') as Extract<ClaudeEvent, { type: 'done' }>;
    const info = JSON.parse(done.text);
    expect(info.key).toBeNull();
    expect(info.token).toBeNull();
  });
  it('strips ELECTRON_RUN_AS_NODE from child env (the desktop server runs with it set)', async () => {
    process.env.ELECTRON_RUN_AS_NODE = '1';
    const ev = await run('env');
    delete process.env.ELECTRON_RUN_AS_NODE;
    const done = ev.find((e) => e.type === 'done') as Extract<ClaudeEvent, { type: 'done' }>;
    expect(JSON.parse(done.text).electron).toBeNull();
  });
  it('accepts the binary as a function, resolved at each run', async () => {
    let calls = 0;
    process.env.FAKE_CLAUDE_MODE = 'ok';
    const r = createCliRunner(() => { calls++; return FAKE; });
    expect(calls).toBe(0);
    const ev = await collect(r.run({ prompt: 'hi', tools: 'none' }));
    expect(ev.at(-1)).toMatchObject({ type: 'done' });
    expect(calls).toBe(1);
  });
  it('tracks live children; killChildren ends them', async () => {
    process.env.FAKE_CLAUDE_MODE = 'hang';
    const p = collect(createCliRunner(FAKE).run({ prompt: 'hi', tools: 'none' }));
    const until = Date.now() + 5000;
    while (liveChildCount() === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    expect(liveChildCount()).toBe(1);
    killChildren();
    const ev = await p;
    expect(ev.at(-1)).toMatchObject({ type: 'error' });
    expect(liveChildCount()).toBe(0);
  });
  it('runs in workspaceDir', async () => {
    const ev = await run('env');
    const done = ev.find((e) => e.type === 'done') as Extract<ClaudeEvent, { type: 'done' }>;
    expect(fs.realpathSync(JSON.parse(done.text).cwd)).toBe(fs.realpathSync(path.join(home, 'workspace')));
  });
  it('passes args through without the prompt', async () => {
    const ev = await run('args');
    const done = ev.find((e) => e.type === 'done') as Extract<ClaudeEvent, { type: 'done' }>;
    const args = JSON.parse(done.text);
    expect(args[0]).toBe('-p');
    expect(args).not.toContain('hi');
  });
  it('writes the prompt to stdin, including prompts over the 128 KiB argv limit', async () => {
    process.env.FAKE_CLAUDE_MODE = 'stdin';
    const big = 'é'.repeat(100_000) + '\nend --not-a-flag';
    const ev = await collect(createCliRunner(FAKE).run({ prompt: big, tools: 'web', resume: 'abc', fork: true }));
    const done = ev.find((e) => e.type === 'done') as Extract<ClaudeEvent, { type: 'done' }>;
    const info = JSON.parse(done.text);
    expect(info.stdin).toBe(big);
    expect(info.args).not.toContain(big);
    expect(info.args).toContain('--fork-session');
  });
  it('classifies failures', async () => {
    const last = async (m: string) => (await run(m)).at(-1);
    expect(await run('ok', '/nonexistent/claude-bin')).toEqual([expect.objectContaining({ type: 'error', error: 'not_installed' })]);
    expect(await last('logged_out')).toMatchObject({ type: 'error', error: 'logged_out' });
    expect(await last('rate_limit')).toMatchObject({ type: 'error', error: 'rate_limited' });
    expect(await last('missing')).toMatchObject({ type: 'error', error: 'session_missing' });
    expect(await last('crash')).toMatchObject({ type: 'error', error: 'failed' });
  });
  it('collapses blank-line runs (the ssh helper\'s heartbeat) in the stderr message', async () => {
    expect((await run('blanks')).at(-1)).toMatchObject({ type: 'error', message: 'kaboom\nmore' });
  });
  it('emits exactly one terminal event', async () => {
    for (const m of ['ok', 'missing', 'crash', 'logged_out']) {
      const ev = await run(m);
      expect(ev.filter((e) => e.type === 'done' || e.type === 'error')).toHaveLength(1);
    }
  });
  it('abort kills the child', async () => {
    process.env.FAKE_CLAUDE_MODE = 'hang';
    const ac = new AbortController();
    const p = collect(createCliRunner(FAKE).run({ prompt: 'hi', tools: 'none' }, ac.signal));
    setTimeout(() => ac.abort(), 300);
    const ev = await p;
    expect(ev.filter((e) => e.type === 'done')).toHaveLength(0);
    expect(ev.at(-1)).toMatchObject({ type: 'error', error: 'failed' });
  });
});

describe('createFakeRunner', () => {
  it('yields scripted events', async () => {
    const r = createFakeRunner(() => [{ type: 'text', delta: 'a' }]);
    expect(await collect(r.run({ prompt: 'x', tools: 'none' }))).toEqual([{ type: 'text', delta: 'a' }]);
  });
});
