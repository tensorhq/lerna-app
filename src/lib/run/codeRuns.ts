import type { CodeCell, RunOutput } from './types';
import { messageBlocks } from './blocks';
import type { createRepo } from '@/lib/db/repo';

export type ReportedRun = { messageId: string; index: number; ranAt: number };

/** Student-derived text goes into the prompt: angle brackets are swapped so it cannot close or open a block. */
const defang = (s: string): string => s.replace(/</g, '‹').replace(/>/g, '›');
const cut = (s: string, max: number): string => {
  const d = defang(s);
  return d.length <= max ? d : d.slice(0, max - 1) + '…';
};
const firstLine = (t: string): string => t.split('\n').map((l) => l.trim()).find((l) => l) ?? '';

/** First non-empty stdout line, else the value, else stderr; an image alone is "(figure)". */
function outputLine(output: RunOutput[]): string {
  const of = (type: 'stdout' | 'value' | 'stderr') =>
    output.map((o) => (o.type === type ? firstLine(o.text) : '')).find((l) => l) ?? '';
  return of('stdout') || of('value') || of('stderr') || (output.some((o) => o.type === 'image') ? '(figure)' : '');
}

function changedLine(original: string, edited: string): string {
  const had = new Set(original.split('\n').map((l) => l.trim()));
  const added = edited.split('\n').map((l) => l.trim()).filter((l) => l && !had.has(l));
  return added.slice(0, 2).map((l) => cut(l, 120)).join(' | ');
}

/**
 * The `<code_runs>` block for the teacher: what the student ran since the last teacher turn.
 * `original` gives the teacher's code for a cell (null: the block no longer exists, so the run is skipped).
 */
export function buildCodeRunsBlock(
  cells: CodeCell[],
  blockNumber: (c: CodeCell) => string,
  original: (c: CodeCell) => string | null,
): { block: string; reported: ReportedRun[] } {
  const lines: string[] = [];
  const reported: ReportedRun[] = [];
  for (const c of cells) {
    if (c.ranAt == null) continue;
    const orig = original(c);
    if (orig == null) continue;
    const edited = c.lastCode != null && c.lastCode !== orig;
    const status = c.status === 'error' || c.status === 'interrupted' || c.status === 'timeout' ? c.status : 'ok';
    lines.push(`Block ${blockNumber(c)} (${edited ? 'edited' : 'as written'}): ${status}`);
    if (edited) {
      const ch = changedLine(orig, c.lastCode!);
      if (ch) lines.push(`  changed: ${ch}`);
    }
    const out = c.output ?? [];
    const err = status === 'error' ? out.find((o): o is Extract<RunOutput, { type: 'error' }> => o.type === 'error') : undefined;
    if (err) lines.push(`  error: ${cut(`${err.ename}: ${err.evalue}`.replace(/\s*\n\s*/g, ' '), 160)}`);
    else if (status !== 'interrupted') {
      const o = outputLine(out);
      if (o) lines.push(`  output: ${cut(o, 160)}`);
    }
    reported.push({ messageId: c.messageId, index: c.index, ranAt: c.ranAt });
  }
  if (!lines.length) return { block: '', reported: [] };
  return { block: `<code_runs>\n${lines.join('\n')}\n</code_runs>\n\n`, reported };
}

type Repo = Pick<ReturnType<typeof createRepo>, 'unreportedRuns' | 'listMessages' | 'listSideQuestions' | 'listSideTurns'>;

/** Builds the block for a lesson's unreported runs, numbering blocks the way the page does. */
export function unreportedCodeRuns(repo: Repo, lessonId: string): { block: string; reported: ReportedRun[] } {
  const cells = repo.unreportedRuns(lessonId);
  if (!cells.length) return { block: '', reported: [] };
  const info = new Map<string, { label: string; code: string }>();
  const key = (id: string, i: number) => `${id}:${i}`;
  let n = 0;
  for (const m of repo.listMessages(lessonId)) {
    if (m.role !== 'teacher') continue;
    for (const b of messageBlocks(m.content)) info.set(key(m.id, b.index), { label: String(++n), code: b.code });
  }
  repo.listSideQuestions(lessonId).forEach((sq, k) => {
    for (const t of repo.listSideTurns(sq.id)) {
      if (t.role !== 'assistant') continue;
      for (const b of messageBlocks(t.content))
        info.set(key(t.id, b.index), { label: `in side question ${k + 1}, block ${b.index + 1}`, code: b.code });
    }
  });
  return buildCodeRunsBlock(
    cells,
    (c) => info.get(key(c.messageId, c.index))?.label ?? '',
    (c) => info.get(key(c.messageId, c.index))?.code ?? null,
  );
}
