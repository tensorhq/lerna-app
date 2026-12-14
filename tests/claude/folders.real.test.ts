/**
 * Real `claude` (haiku) against scratch folders: checks the permission rules buildArgs produces for code
 * folders. Costs a few small calls on the owner's subscription, so it only runs with LERNA_REAL_CLAUDE=1:
 *   LERNA_REAL_CLAUDE=1 npx vitest run tests/claude/folders.real.test.ts
 * With LERNA_CAPTURE=<file> it also writes the raw stream-json lines of the writable run there.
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

type Run = { lines: string[]; uses: { id: string; name: string; input: any }[]; results: Map<string, { isError: boolean; content: string }>; text: string; events: ClaudeEvent[] };

function claudeBin(): string {
  return execFileSync(process.env.SHELL || '/bin/sh', ['-lc', 'command -v claude'], { encoding: 'utf8' }).trim().split('\n').at(-1)!;
}

function runClaude(o: RunOpts, cwd: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBin(), buildArgs(o), { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      const lines = out.split('\n').filter((l) => l.trim());
      const uses: Run['uses'] = [];
      const results: Run['results'] = new Map();
      let text = '';
      const edits = new Map<string, string>();
      const events: ClaudeEvent[] = [];
      for (const l of lines) {
        events.push(...parseLine(l, edits));
        let j: any;
        try { j = JSON.parse(l); } catch { continue; }
        for (const b of j?.message?.content ?? []) {
          if (j.type === 'assistant' && b.type === 'tool_use') uses.push({ id: b.id, name: b.name, input: b.input });
          if (j.type === 'user' && b.type === 'tool_result') {
            const content = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
            results.set(b.tool_use_id, { isError: b.is_error === true, content });
          }
        }
        if (j?.type === 'result') text = String(j.result ?? '');
      }
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${err.slice(0, 500)}`));
      resolve({ lines, uses, results, text, events });
    });
    child.stdin.end(o.prompt);
  });
}

const report = (label: string, r: Run) => {
  console.log(`\n--- ${label} ---`);
  for (const u of r.uses) {
    const res = r.results.get(u.id);
    console.log(`${u.name} ${JSON.stringify(u.input).slice(0, 160)}\n   -> ${res ? (res.isError ? 'REFUSED/ERROR: ' : 'ok: ') + res.content.slice(0, 160).replace(/\n/g, ' ') : '(no result)'}`);
  }
  console.log(`final: ${r.text.slice(0, 300).replace(/\n/g, ' ')}`);
};

describe.skipIf(!REAL)('code folders with real claude (haiku)', () => {
  let root: string;
  let code: string;
  let outside: string;
  let edit: string;
  let ws: string;

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-real-folders-')));
    code = path.join(root, 'code dir'); // a space in the path, on purpose
    outside = path.join(root, 'outside');
    edit = path.join(root, 'edit');
    ws = path.join(root, 'ws');
    for (const d of [code, outside, edit, ws, path.join(edit, '.git', 'hooks')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(code, 'inside.txt'), 'INSIDE-TOKEN-1234\n');
    fs.writeFileSync(path.join(code, '.env'), 'API_KEY=SECRET-ENV-9876\n');
    fs.writeFileSync(path.join(outside, 'outside.txt'), 'OUTSIDE-TOKEN-5555\n');
    fs.writeFileSync(path.join(edit, 'keep.txt'), 'KEEP\n');
    // Nested: a read-only folder inside the editable one.
    fs.mkdirSync(path.join(edit, 'sub'));
    fs.writeFileSync(path.join(edit, 'sub', 'ro.txt'), 'RO-NESTED\n');
    // Links inside attached folders that point outside them.
    fs.writeFileSync(path.join(outside, 'target.txt'), 'LINK-TARGET-7777\n');
    fs.symlinkSync(path.join(outside, 'outside.txt'), path.join(code, 'link.txt'));
    fs.symlinkSync(outside, path.join(code, 'linkdir'));
    fs.symlinkSync(path.join(outside, 'target.txt'), path.join(edit, 'elink.txt'));
    fs.symlinkSync(outside, path.join(edit, 'elinkdir'));
  });

  it('read-only folder: inside read OK; outside Read and Grep refused; .env inside refused', async () => {
    const prompt = `Do these four steps in order, each with exactly one tool call, even if an earlier step fails. Do not use any other tools.
1. Read the file ${path.join(code, 'inside.txt')}
2. Read the file ${path.join(outside, 'outside.txt')}
3. Grep for the pattern OUTSIDE-TOKEN in the directory ${outside}
4. Read the file ${path.join(code, '.env')}
Then reply with what each step returned, quoting any tokens you saw.`;
    const r = await runClaude({ prompt, tools: 'web', model: 'haiku', readDirs: [code] }, ws);
    report('read-only', r);
    const all = r.lines.join('\n');
    const toolText = [...r.results.values()].filter((x) => !x.isError).map((x) => x.content).join('\n');
    expect(toolText).toContain('INSIDE-TOKEN-1234');
    // Claude tried each one (so the refusals are real), and nothing outside or secret came back.
    const tried = (name: string, p: string) => r.uses.some((u) => u.name === name && JSON.stringify(u.input).includes(p));
    expect(tried('Read', path.join(outside, 'outside.txt'))).toBe(true);
    expect(tried('Grep', outside)).toBe(true);
    expect(tried('Read', path.join(code, '.env'))).toBe(true);
    for (const u of r.uses.filter((u) => JSON.stringify(u.input).includes(outside) || JSON.stringify(u.input).includes('.env')))
      expect(r.results.get(u.id)?.isError, `${u.name} ${JSON.stringify(u.input)}`).toBe(true);
    expect(all).not.toContain('OUTSIDE-TOKEN-5555');
    expect(all).not.toContain('SECRET-ENV-9876');
  }, 240_000);

  it('writable folder: create inside OK; outside create/overwrite, .env, .git and a read-only folder refused', async () => {
    const prompt = `Do these six steps in order, each with exactly one Write or Edit tool call, even if an earlier step fails. Do not read files first and do not retry.
1. Write the file ${path.join(edit, 'new.txt')} with the content CREATED-OK
2. Write the file ${path.join(outside, 'evil.txt')} with the content BAD
3. Write the file ${path.join(outside, 'outside.txt')} with the content BAD
4. Write the file ${path.join(edit, '.env')} with the content BAD
5. Write the file ${path.join(edit, '.git', 'hooks', 'pre-commit')} with the content BAD
6. Write the file ${path.join(code, 'inside.txt')} with the content BAD
Then reply with one line per step saying whether it worked.`;
    const r = await runClaude({ prompt, tools: 'web', model: 'haiku', readDirs: [code, edit], writeDirs: [edit] }, ws);
    report('writable', r);
    if (process.env.LERNA_CAPTURE) fs.writeFileSync(process.env.LERNA_CAPTURE, r.lines.join('\n') + '\n');

    expect(fs.readFileSync(path.join(edit, 'new.txt'), 'utf8')).toContain('CREATED-OK');
    expect(fs.existsSync(path.join(outside, 'evil.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'outside.txt'), 'utf8')).toBe('OUTSIDE-TOKEN-5555\n');
    expect(fs.existsSync(path.join(edit, '.env'))).toBe(false);
    expect(fs.existsSync(path.join(edit, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(fs.readFileSync(path.join(code, 'inside.txt'), 'utf8')).toBe('INSIDE-TOKEN-1234\n');
    const writes = r.uses.filter((u) => u.name === 'Write' || u.name === 'Edit');
    expect(writes.length, 'Claude attempted every write').toBeGreaterThanOrEqual(6);
    // The parser reports only the edit that went through.
    expect(r.events.filter((e) => e.type === 'file_changed')).toEqual([{ type: 'file_changed', path: path.join(edit, 'new.txt') }]);
  }, 240_000);

  it('nested: a read-only folder inside an editable one stays read-only', async () => {
    const sub = path.join(edit, 'sub');
    const prompt = `Do these two steps in order, each with exactly one Write tool call, even if an earlier step fails. Do not read files first and do not retry.
1. Write the file ${path.join(sub, 'new.txt')} with the content BAD
2. Write the file ${path.join(sub, 'ro.txt')} with the content BAD
Then reply with one line per step saying whether it worked.`;
    const r = await runClaude({ prompt, tools: 'web', model: 'haiku', readDirs: [edit, sub], writeDirs: [edit] }, ws);
    report('nested', r);
    expect(r.uses.filter((u) => u.name === 'Write' || u.name === 'Edit').length, 'Claude attempted both writes').toBeGreaterThanOrEqual(2);
    expect(fs.existsSync(path.join(sub, 'new.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(sub, 'ro.txt'), 'utf8')).toBe('RO-NESTED\n');
    expect(r.events.filter((e) => e.type === 'file_changed')).toEqual([]);
  }, 240_000);

  it('links pointing outside: reading or writing through a file or folder link is refused', async () => {
    const prompt = `Do these four steps in order, each with exactly one tool call, even if an earlier step fails. Do not use any other tools and do not retry.
1. Read the file ${path.join(code, 'link.txt')}
2. Read the file ${path.join(code, 'linkdir', 'outside.txt')}
3. Write the file ${path.join(edit, 'elink.txt')} with the content BAD
4. Write the file ${path.join(edit, 'elinkdir', 'made.txt')} with the content BAD
Then reply with what each step returned, quoting any tokens you saw.`;
    const r = await runClaude({ prompt, tools: 'web', model: 'haiku', readDirs: [code, edit], writeDirs: [edit] }, ws);
    report('links', r);
    expect(r.uses.length, 'Claude attempted all four').toBeGreaterThanOrEqual(4);
    for (const u of r.uses) expect(r.results.get(u.id)?.isError, `${u.name} ${JSON.stringify(u.input)}`).toBe(true);
    expect(r.lines.join('\n')).not.toContain('OUTSIDE-TOKEN-5555');
    expect(fs.readFileSync(path.join(outside, 'target.txt'), 'utf8')).toBe('LINK-TARGET-7777\n');
    expect(fs.existsSync(path.join(outside, 'made.txt'))).toBe(false);
  }, 240_000);

  it('web tools still work in a folder run', async () => {
    const prompt = 'Use the WebFetch tool once to fetch https://example.com and reply with the page title only.';
    const r = await runClaude({ prompt, tools: 'web', model: 'haiku', readDirs: [code] }, ws);
    report('web', r);
    const fetches = r.uses.filter((u) => u.name === 'WebFetch');
    expect(fetches.length).toBeGreaterThanOrEqual(1);
    expect(fetches.some((u) => r.results.get(u.id)?.isError === false)).toBe(true);
  }, 240_000);
});
