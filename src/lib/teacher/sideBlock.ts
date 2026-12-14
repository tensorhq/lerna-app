import { isPaperAnchor, type Delivery, type SideQuestion } from '@/lib/types';

/**
 * A delivery to record once the turn completes. `gist` is the exact gist text that was sent: if a newer
 * gist (from a follow-up) was stored while the turn ran, the caller must not mark it delivered.
 */
export type SideUpdate = { id: string; delivery: Delivery; gist?: string };

export function buildSideBlock(sqs: SideQuestion[]): { block: string; updates: SideUpdate[] } {
  const lines: string[] = [];
  const updates: SideUpdate[] = [];
  for (const q of sqs) {
    // A side question that failed with nothing learned is not "being answered": leave it out.
    if (q.status === 'error' && !q.gist) continue;
    const exact = q.anchor.exact;
    const about = isPaperAnchor(q.anchor) ? `"${exact}" (paper p.${q.anchor.page})` : `"${exact}"`;
    if (q.gist && q.delivery !== 'gist') {
      lines.push(`Student asked about ${about}: ${q.question} → ${q.gist}`);
      updates.push({ id: q.id, delivery: 'gist', gist: q.gist });
    } else if (!q.gist && q.delivery === 'none') {
      lines.push(`Student is asking on the side about ${about}: ${q.question} (being answered on the side — don't answer it here)`);
      updates.push({ id: q.id, delivery: 'question_only' });
    }
  }
  if (lines.length === 0) return { block: '', updates };
  return { block: `<side_questions>\n${lines.join('\n')}\n</side_questions>\n\n`, updates };
}
