import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseLine } from '@/lib/claude/stream';

const SID = '14e7535e-5b49-4d55-9caa-707a7d610c1c';
const init = `{"type":"system","subtype":"init","cwd":"/tmp/x","session_id":"${SID}","tools":["WebFetch","WebSearch"],"mcp_servers":[],"model":"claude-opus-5-5","permissionMode":"default"}`;
const delta = `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello there"}},"session_id":"${SID}","parent_tool_use_id":null,"uuid":"101c50b3-6860-4a79-b7bf-70b14b9df57b"}`;
const assistant = `{"type":"assistant","message":{"model":"claude-opus-5-5","id":"msg_1","type":"message","role":"assistant","content":[{"type":"text","text":"Hello there, nice to meet you!"}],"stop_reason":null},"parent_tool_use_id":null,"session_id":"${SID}"}`;
const toolUse = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"WebSearch","input":{"query":"x"}}]},"session_id":"${SID}"}`;
const toolResult = `{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_1","type":"tool_result","content":"stuff"}]},"session_id":"${SID}"}`;
const result = `{"type":"result","subtype":"success","is_error":false,"result":"Hello there, nice to meet you!","stop_reason":"end_turn","session_id":"${SID}","total_cost_usd":0.22}`;
const hook = `{"type":"system","subtype":"hook_started","hook_id":"4ac9","hook_name":"SessionStart:startup","session_id":"${SID}"}`;
const status = `{"type":"system","subtype":"status","status":"requesting","session_id":"${SID}"}`;
const rate = `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"},"session_id":"${SID}"}`;
const missing = `{"type":"result","subtype":"error_during_execution","is_error":true,"num_turns":0,"session_id":"00000000-0000-0000-0000-000000000000","errors":["No conversation found with session ID: 00000000-0000-0000-0000-000000000000"],"startup_failure_reason":"resume_target_not_found"}`;

describe('parseLine', () => {
  it('init → session', () => expect(parseLine(init)).toEqual([{ type: 'session', sessionId: SID }]));
  it('text delta → text', () => expect(parseLine(delta)).toEqual([{ type: 'text', delta: 'Hello there' }]));
  it('result → done with text and session', () =>
    expect(parseLine(result)).toEqual([{ type: 'done', sessionId: SID, text: 'Hello there, nice to meet you!' }]));
  it('assistant message emits nothing (deltas carried the text)', () => expect(parseLine(assistant)).toEqual([]));
  it('ignores tool, hook, status, rate-limit, other stream events, junk', () => {
    for (const l of [toolUse, toolResult, hook, status, rate, '', 'not json', '{"type":"stream_event","event":{"type":"message_start"}}'])
      expect(parseLine(l)).toEqual([]);
  });
  it('error result with resume_target_not_found → session_missing', () => {
    const [e] = parseLine(missing);
    expect(e).toMatchObject({ type: 'error', error: 'session_missing' });
  });
  it('error result classified by text', () => {
    const mk = (t: string) => `{"type":"result","subtype":"success","is_error":true,"result":"${t}","session_id":"s"}`;
    expect(parseLine(mk('Not logged in · Please run /login'))[0]).toMatchObject({ error: 'logged_out' });
    expect(parseLine(mk('5-hour usage limit reached'))[0]).toMatchObject({ error: 'rate_limited' });
    expect(parseLine(mk('boom'))[0]).toMatchObject({ error: 'failed' });
  });
});

describe('parseLine: changed files (Edit/Write)', () => {
  const use = (id: string, name: string, input: object) =>
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, session_id: SID });
  const res = (id: string, isError = false) =>
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: isError ? 'denied' : 'ok', ...(isError ? { is_error: true } : {}) }] }, session_id: SID });

  it('an Edit/Write that succeeded → file_changed with its file_path', () => {
    const edits = new Map<string, string>();
    expect(parseLine(use('t1', 'Write', { file_path: '/p/new.txt', content: 'x' }), edits)).toEqual([]);
    expect(parseLine(res('t1'), edits)).toEqual([{ type: 'file_changed', path: '/p/new.txt' }]);
    parseLine(use('t2', 'Edit', { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' }), edits);
    expect(parseLine(res('t2'), edits)).toEqual([{ type: 'file_changed', path: '/p/a.ts' }]);
  });
  it('a refused edit, a Read, and calls without the edits map are not changes', () => {
    const edits = new Map<string, string>();
    parseLine(use('t1', 'Write', { file_path: '/out/evil.txt', content: 'x' }), edits);
    expect(parseLine(res('t1', true), edits)).toEqual([]);
    parseLine(use('t2', 'Read', { file_path: '/p/a.ts' }), edits);
    expect(parseLine(res('t2'), edits)).toEqual([]);
    expect(parseLine(use('t3', 'Write', { file_path: '/p/x', content: '' }))).toEqual([]);
    expect(parseLine(res('t3'))).toEqual([]);
  });
});

describe('parseLine: real Write stream (tests/fixtures/stream-edit.jsonl, captured 2026-12-11, haiku)', () => {
  it('lists the created file, not the refused one', () => {
    const lines = fs.readFileSync(path.resolve(__dirname, '../fixtures/stream-edit.jsonl'), 'utf8').split('\n');
    const edits = new Map<string, string>();
    const ev = lines.flatMap((l) => parseLine(l, edits));
    expect(ev).toEqual([{ type: 'file_changed', path: '/private/var/folders/31/wb1t8hks3_jc5qts8c1zyk340000gn/T/lerna-real-folders-rEqARl/edit/new.txt' }]);
    expect(lines.flatMap((l) => parseLine(l))).toEqual([]);
  });
});

describe('permission denials', () => {
  // The shape the real CLI printed (tests/claude/denials.real.test.ts, 2026-12-16).
  const denials = [
    { tool_name: 'Read', tool_use_id: 'toolu_1', tool_input: { file_path: '/x/outside/outside.txt' } },
    { tool_name: 'Grep', tool_use_id: 'toolu_2', tool_input: { pattern: 'TOKEN', path: '/x/outside' } },
    { tool_name: 'Glob', tool_use_id: 'toolu_3', tool_input: { pattern: '*.py', path: '/x/glob' } },
    { tool_name: 'Glob', tool_use_id: 'toolu_4', tool_input: { pattern: '/x/**/*.py' } },
    { tool_name: 'Edit', tool_use_id: 'toolu_5', tool_input: { file_path: '/x/edit.txt' } },
    { tool_name: 'WebFetch', tool_use_id: 'toolu_6', tool_input: { url: 'https://example.com' } },
  ];
  const line = (extra: object) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: SID, ...extra });

  it('result with permission_denials → denied (Read/Grep/Glob paths) before done', () =>
    expect(parseLine(line({ permission_denials: denials }))).toEqual([
      { type: 'denied', denials: [{ tool: 'Read', path: '/x/outside/outside.txt' }, { tool: 'Grep', path: '/x/outside' }, { tool: 'Glob', path: '/x/glob' }] },
      { type: 'done', sessionId: SID, text: 'ok' },
    ]));
  it('empty or only other tools → just done', () => {
    expect(parseLine(line({ permission_denials: [] }))).toEqual([{ type: 'done', sessionId: SID, text: 'ok' }]);
    expect(parseLine(line({ permission_denials: denials.slice(4) }))).toEqual([{ type: 'done', sessionId: SID, text: 'ok' }]);
    expect(parseLine(line({ permission_denials: 'junk' }))).toEqual([{ type: 'done', sessionId: SID, text: 'ok' }]);
  });
  it('an error result reports no denials (a missing session must still be seen first)', () =>
    expect(parseLine(line({ is_error: true, result: 'boom', permission_denials: denials })).map((e) => e.type)).toEqual(['error']));
});
