import { LIMITS, tooLong } from '@/lib/limits';
import type { CellRef } from './types';

/** Validates { kind, messageId, index, code } of the run and cell-edit routes. A Response means refuse with it. */
export function parseCellBody(body: unknown, allowNull: boolean): { ref: CellRef; code: string | null } | Response {
  const b = body as Record<string, unknown> | null;
  const bad = (m: string) => Response.json({ error: m }, { status: 400 });
  if (!b || typeof b !== 'object') return bad('invalid body');
  if (b.kind !== 'lesson' && b.kind !== 'side') return bad('kind must be lesson or side');
  if (typeof b.messageId !== 'string' || !b.messageId || b.messageId.length > 100) return bad('invalid messageId');
  if (typeof b.index !== 'number' || !Number.isInteger(b.index) || b.index < 0) return bad('invalid index');
  if (b.code === null && allowNull) return { ref: { kind: b.kind, messageId: b.messageId, index: b.index }, code: null };
  if (typeof b.code !== 'string') return bad('code must be a string');
  if (b.code.length > LIMITS.code) return tooLong('code', LIMITS.code);
  return { ref: { kind: b.kind, messageId: b.messageId, index: b.index }, code: b.code };
}
