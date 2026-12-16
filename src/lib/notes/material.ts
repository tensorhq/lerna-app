import { createHash } from 'node:crypto';
import type { Lesson, Message, SideQuestion, SideTurn } from '../types';
import { stepOfSide } from './sides';
import { stripPaperLinks } from '../paper/links';
import { stripCodeLinks } from '../repo/links';

const stripLinks = (s: string) => stripCodeLinks(stripPaperLinks(s));

export type SideMaterial = { id: string; anchorText: string; question: string; thread: string; gist: string };
export type StepMaterial = { stepId: string; title: string; index: number; done: boolean;
  teacher: string[]; student: string[]; sides: SideMaterial[] };

/** A side question as the notes writer sees it (callers pass only done sides with a gist). */
export function sideMaterial(sq: SideQuestion, turns: SideTurn[]): SideMaterial {
  return {
    id: sq.id,
    anchorText: sq.anchor.exact,
    question: sq.question,
    thread: turns.map((t) => `${t.role === 'user' ? 'Student' : 'Teacher'}: ${stripLinks(t.content)}`).join('\n'),
    gist: sq.gist ?? '',
  };
}

/** Everything the notes writer may use for one outline step. Pure: no DB access. */
export function buildStepMaterial(
  lesson: Pick<Lesson, 'outline'>,
  messages: Message[],
  sides: SideQuestion[],
  turns: Record<string, SideTurn[]>,
  stepId: string,
): StepMaterial {
  const index = lesson.outline.findIndex((s) => s.id === stepId);
  const step = lesson.outline[index];
  const ordered = [...messages].sort((a, b) => a.seq - b.seq);
  const teacher: string[] = [];
  let firstIdx = -1;
  let lastIdx = -1;
  ordered.forEach((m, i) => {
    if (m.role !== 'teacher' || !m.segments) return;
    const mine = m.segments.filter((s) => s.stepId === stepId);
    if (mine.length === 0) return;
    for (const s of mine) teacher.push(stripLinks(m.content.slice(s.start, s.end)));
    if (firstIdx < 0) firstIdx = i;
    lastIdx = i;
  });
  const student = ordered
    .map((m, i) => ({ m, i }))
    .filter(({ m, i }) => m.role === 'user' && firstIdx >= 0 && i > firstIdx && i < lastIdx)
    .map(({ m }) => m.content);
  const sideMat: SideMaterial[] = sides
    .filter((sq) => sq.status === 'done' && !!sq.gist && stepOfSide(sq, messages) === stepId)
    .map((sq) => sideMaterial(sq, turns[sq.id] ?? []));
  return { stepId, title: step?.title ?? '', index, done: step?.done ?? false, teacher, student, sides: sideMat };
}

/** sha1 of a stable JSON rendering (fixed key order) of the material. */
export function materialHash(m: StepMaterial): string {
  const stable = {
    stepId: m.stepId, title: m.title, index: m.index, done: m.done, teacher: m.teacher, student: m.student,
    sides: m.sides.map((s) => ({ id: s.id, anchorText: s.anchorText, question: s.question, thread: s.thread, gist: s.gist })),
  };
  return createHash('sha1').update(JSON.stringify(stable)).digest('hex');
}
