import type { Lesson, Note } from '@/lib/types';

/** One outline step's notes as the Notes view shows them. `index` is the step's 0-based position. */
export type NotesSection = {
  stepId: string;
  title: string;
  index: number;
  done: boolean;
  /** Null until the step has notes. */
  body: string | null;
  margins: Record<string, string>;
  status: 'draft' | 'final' | null;
  /** The note was written from different material than the step has now. */
  stale: boolean;
  /** A notes job for this step is queued or running. */
  updating: boolean;
};

/** Sections in outline order; notes of steps no longer in the outline are left out. */
export function buildNotesSections(lesson: Lesson, notes: Note[], stale: string[], updating: string[]): NotesSection[] {
  const byStep = new Map(notes.map((n) => [n.stepId, n]));
  const staleSet = new Set(stale);
  const updatingSet = new Set(updating);
  return lesson.outline.map((s, index) => {
    const n = byStep.get(s.id);
    return {
      stepId: s.id,
      title: s.title,
      index,
      done: s.done,
      body: n?.body ?? null,
      margins: n?.margins ?? {},
      status: n?.status ?? null,
      stale: staleSet.has(s.id),
      updating: updatingSet.has(s.id),
    };
  });
}
