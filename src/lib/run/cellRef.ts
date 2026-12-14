import type { Repo } from '@/lib/db/repo';
import { messageBlocks } from './blocks';
import { blockHash } from './hash';
import type { CellRef } from './types';

/** The ref does not name a Python block of a teacher message or side answer of this lesson. */
export class CellNotFoundError extends Error {
  constructor(message = 'Code block not found') {
    super(message);
    this.name = 'CellNotFoundError';
  }
}

/**
 * The block a ref names: for 'lesson', a teacher message of this lesson; for 'side', an assistant turn of one
 * of this lesson's side questions. Its content must have a Python block at `index`. Server-only (hashes).
 */
export function resolveBlock(repo: Repo, lessonId: string, ref: CellRef): { code: string; originalHash: string } {
  if (!ref || typeof ref.messageId !== 'string' || !Number.isInteger(ref.index) || ref.index < 0) throw new CellNotFoundError();
  let content: string | undefined;
  if (ref.kind === 'lesson') {
    content = repo.listMessages(lessonId).find((m) => m.id === ref.messageId && m.role === 'teacher')?.content;
  } else if (ref.kind === 'side') {
    for (const q of repo.listSideQuestions(lessonId)) {
      const t = repo.listSideTurns(q.id).find((x) => x.id === ref.messageId && x.role === 'assistant');
      if (t) { content = t.content; break; }
    }
  }
  if (content == null) throw new CellNotFoundError();
  const block = messageBlocks(content)[ref.index];
  if (!block) throw new CellNotFoundError();
  return { code: block.code, originalHash: blockHash(block.code) };
}
