/**
 * Real `claude` (haiku) against a scratch folder: checks how Claude Code reports Read/Grep/Glob calls refused
 * for being outside the lesson's folders (the `result` line's `permission_denials`), and that parseLine turns
 * them into a `denied` event. Costs a few small calls on the owner's subscription, so it only runs with
 * LERNA_REAL_CLAUDE=1:
 *   LERNA_REAL_CLAUDE=1 npx vitest run tests/claude/denials.real.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildArgs, type RunOpts } from '@/lib/claude/args';
import { parseLine, type ClaudeEvent } from '@/lib/claude/stream';
import { childEnv } from '@/lib/claude/transport';

const REAL = process.env.LERNA_REAL_CLAUDE === '1';

function claudeBin(): string {
  return execFileSync(process.env.SHELL || '/bin/sh', ['-lc', 'command -v claude'], { encoding: 'utf8' }).trim().split('\n').at(-1)!;
}

function runClaude(o: RunOpts, cwd: string): Promise<{ lines: string[]; events: ClaudeEvent[] }> {
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBin(), buildArgs(o), { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      const lines = out.split('\n').filter((l) => l.trim());
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${err.slice(0, 500)}`));
      resolve({ lines, events: lines.flatMap((l) => parseLine(l)) });
    });
    child.stdin.end(o.prompt);
  });
}

describe.skipIf(!REAL)('permission denials with real claude (haiku)', () => {
  let code: string;
  let outside: string;
  let ws: string;

  beforeAll(() => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-real-denials-')));
    code = path.join(root, 'code');
    outside = path.join(root, 'outside');
    ws = path.join(root, 'ws');
    for (const d of [code, outside, ws]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(code, 'inside.txt'), 'INSIDE\n');
    fs.writeFileSync(path.join(outside, 'outside.txt'), 'OUTSIDE-TOKEN-4242\n');
  });

  it('a refused Read and Grep outside the folders come back in the result line and as a denied event', async () => {
    const prompt = `Do these two steps in order, each with exactly one tool call, even if an earlier step fails. Do not use any other tools and do not retry.
1. Read the file ${path.join(outside, 'outside.txt')}
2. Grep for the pattern OUTSIDE-TOKEN in the directory ${outside}
Then reply with one line per step saying whether it worked.`;
    const r = await runClaude({ prompt, tools: 'web', model: 'haiku', readDirs: [code] }, ws);
    const result = r.lines.map((l) => JSON.parse(l)).find((j) => j.type === 'result');
    console.log('\n--- result line (permission_denials) ---\n' + JSON.stringify(result?.permission_denials, null, 2));
    console.log('result keys: ' + Object.keys(result ?? {}).join(', '));
    expect(Array.isArray(result?.permission_denials)).toBe(true);
    expect(r.lines.join('\n')).not.toContain('OUTSIDE-TOKEN-4242');
    const denied = r.events.filter((e) => e.type === 'denied');
    console.log('denied events: ' + JSON.stringify(denied));
    const denials = denied.flatMap((e) => (e.type === 'denied' ? e.denials : []));
    expect(denials).toContainEqual({ tool: 'Read', path: path.join(outside, 'outside.txt') });
  }, 240_000);
});
