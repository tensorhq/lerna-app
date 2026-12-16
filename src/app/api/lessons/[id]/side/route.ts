import { getServer } from '@/lib/server';
import { toSSE } from '@/lib/sse';
import { LIMITS, tooLong } from '@/lib/limits';
import { NotFoundError } from '@/lib/lesson/service';
import { readIndex } from '@/lib/repo/index';
import type { Anchor, CodeAnchor, PaperAnchor } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const str = (v: unknown) => (typeof v === 'string' ? v : null);
const repo = () => getServer().repo;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const a = body?.anchor;
  const exact = str(a?.exact)?.trim();
  const question = str(body?.question)?.trim();
  let anchor: Anchor;
  let messageId = '';
  if (a?.kind === 'paper') {
    const paperId = str(a.paperId);
    const paper = repo().lessonPaper(id);
    if (!exact || !question) return Response.json({ error: 'anchor and question required' }, { status: 400 });
    if (!paper || !paperId || paper.id !== paperId) return Response.json({ error: 'invalid paper anchor' }, { status: 400 });
    if (!Number.isInteger(a.page) || a.page < 1 || a.page > paper.pages) return Response.json({ error: 'invalid paper anchor page' }, { status: 400 });
    anchor = { kind: 'paper', paperId, page: a.page, exact: a.exact, prefix: str(a.prefix) ?? '', suffix: str(a.suffix) ?? '' } satisfies PaperAnchor;
  } else if (a?.kind === 'code') {
    if (!exact || !question) return Response.json({ error: 'anchor and question required' }, { status: 400 });
    const lr = repo().lessonRepo(id);
    const p = str(a.path);
    const ok = lr && str(a.repoId) === lr.id && p && Number.isInteger(a.startLine) && Number.isInteger(a.endLine)
      && a.startLine >= 1 && a.startLine <= a.endLine && readIndex(lr.id, lr.machine)?.includes(p);
    if (!ok) return Response.json({ error: 'invalid code anchor' }, { status: 400 });
    anchor = { kind: 'code', repoId: lr.id, path: p, startLine: a.startLine, endLine: a.endLine, exact: a.exact, prefix: str(a.prefix) ?? '', suffix: str(a.suffix) ?? '' } satisfies CodeAnchor;
  } else {
    messageId = str(a?.messageId) ?? '';
    if (!exact || !messageId || !question) return Response.json({ error: 'anchor and question required' }, { status: 400 });
    anchor = { messageId, exact: str(a.exact)!, prefix: str(a.prefix) ?? '', suffix: str(a.suffix) ?? '' };
  }
  if (question.length > LIMITS.question) return tooLong('question', LIMITS.question);
  if (anchor.exact.length > LIMITS.exact) return tooLong('anchor.exact', LIMITS.exact);
  if (anchor.prefix.length > LIMITS.context || anchor.suffix.length > LIMITS.context) return tooLong('anchor prefix/suffix', LIMITS.context);
  if (messageId && messageId.length > 100) return tooLong('anchor.messageId', 100);
  try {
    const { sideQuestion, events } = getServer().side.ask(id, anchor, question);
    return toSSE(events, { sideQuestionId: sideQuestion.id });
  } catch (err) {
    if (err instanceof NotFoundError) return Response.json({ error: 'not found' }, { status: 404 });
    throw err;
  }
}
