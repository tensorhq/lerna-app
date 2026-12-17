/** One refused read: Read's `file_path` (a file), or Grep's/Glob's `path` (usually a folder). */
export type Denial = { tool: 'Read' | 'Grep' | 'Glob'; path: string };

export type ClaudeErrorKind = 'not_installed' | 'logged_out' | 'rate_limited' | 'session_missing' | 'failed';
export type ClaudeEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; delta: string }
  /**
   * `denied` is only set on a lesson turn's final event: the paths Lerna may offer the reader to allow
   * (see the lesson service).
   */
  | { type: 'done'; sessionId: string; text: string; denied?: string[] }
  /** Read/Grep/Glob calls the permission rules refused (from the `result` line): tool and path as Claude asked. */
  | { type: 'denied'; denials: Denial[] }
  /** A file an Edit/Write call changed (the call succeeded). Only with an `edits` map (see parseLine). */
  | { type: 'file_changed'; path: string }
  | { type: 'error'; error: ClaudeErrorKind; message: string };

export function classifyError(text: string): ClaudeErrorKind {
  if (/No conversation found/i.test(text)) return 'session_missing';
  if (/not logged in|please run \/login|invalid api key|authentication/i.test(text)) return 'logged_out';
  if (/rate limit|usage limit|429/i.test(text)) return 'rate_limited';
  return 'failed';
}

/** The read tools whose refusals are reported as `denied`. */
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);

/**
 * The paths in a `result` line's `permission_denials`, whose items (checked with real claude in
 * tests/claude/denials.real.test.ts) are `{ tool_name, tool_use_id, tool_input }`; Read's input names a
 * `file_path`, Grep's and Glob's a `path`.
 */
function deniedReads(denials: unknown): Denial[] {
  if (!Array.isArray(denials)) return [];
  const out: Denial[] = [];
  for (const d of denials) {
    if (!d || !READ_TOOLS.has(d.tool_name)) continue;
    const p = d.tool_input?.file_path ?? d.tool_input?.path;
    if (typeof p === 'string' && p) out.push({ tool: d.tool_name, path: p });
  }
  return out;
}

/** The file-editing tools whose `file_path` input names the file they change. */
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/**
 * One stream-json line → events. `edits` (one map per run) pairs an Edit/Write `tool_use` (an `assistant`
 * event) with its `tool_result` (a `user` event): a result that isn't an error yields `file_changed`, so a
 * refused edit is never listed as a change.
 */
export function parseLine(line: string, edits?: Map<string, string>): ClaudeEvent[] {
  const s = line.trim();
  if (!s) return [];
  let j: any;
  try { j = JSON.parse(s); } catch { return []; }
  if (!j || typeof j !== 'object') return [];

  if (j.type === 'system' && j.subtype === 'init' && typeof j.session_id === 'string')
    return [{ type: 'session', sessionId: j.session_id }];

  if (j.type === 'stream_event') {
    const e = j.event;
    if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && typeof e.delta.text === 'string')
      return [{ type: 'text', delta: e.delta.text }];
    return [];
  }

  if (edits && (j.type === 'assistant' || j.type === 'user') && Array.isArray(j.message?.content)) {
    const out: ClaudeEvent[] = [];
    for (const b of j.message.content) {
      if (j.type === 'assistant' && b?.type === 'tool_use' && EDIT_TOOLS.has(b.name) && typeof b.id === 'string') {
        const p = b.input?.file_path ?? b.input?.notebook_path;
        if (typeof p === 'string' && p) edits.set(b.id, p);
      } else if (j.type === 'user' && b?.type === 'tool_result' && edits.has(b.tool_use_id)) {
        const p = edits.get(b.tool_use_id)!;
        edits.delete(b.tool_use_id);
        if (b.is_error !== true) out.push({ type: 'file_changed', path: p });
      }
    }
    return out;
  }

  if (j.type === 'result') {
    if (j.is_error) {
      const message = String(j.result ?? j.errors?.join('; ') ?? 'claude failed');
      const error = j.startup_failure_reason === 'resume_target_not_found' ? 'session_missing' : classifyError(message);
      return [{ type: 'error', error, message }];
    }
    const done: ClaudeEvent = { type: 'done', sessionId: String(j.session_id ?? ''), text: String(j.result ?? '') };
    // Only with a successful result, and before done (nothing after done is passed on). An error result
    // stays alone: a missing session must be the first thing runWithSession sees.
    const denials = deniedReads(j.permission_denials);
    return denials.length ? [{ type: 'denied', denials }, done] : [done];
  }
  return [];
}
