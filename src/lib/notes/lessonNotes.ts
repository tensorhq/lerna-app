import type { Repo } from '@/lib/db/repo';
import type { NotesService } from './service';
import type { Lesson } from '@/lib/types';
import { citation } from '@/lib/paper/cite';
import { buildNotesSections, type NotesSection } from './sections';

/**
 * A lesson's notes as the Notes view renders them: sections, each side question's text, and each
 * side's pin number (1-based, by creation, as on the lesson page), and each side's gist.
 */
export function lessonNotes(repo: Repo, notes: Pick<NotesService, 'staleSteps' | 'updating'>, lesson: Lesson): {
  sections: NotesSection[]; questions: Record<string, string>; numbers: Record<string, number>;
  gists: Record<string, string | null>;
} {
  const sections = buildNotesSections(lesson, repo.getNotes(lesson.id), notes.staleSteps(lesson.id), notes.updating(lesson.id));
  const sides = repo.listSideQuestions(lesson.id);
  return {
    sections,
    questions: Object.fromEntries(sides.map((q) => [q.id, q.question])),
    numbers: Object.fromEntries(sides.map((q, i) => [q.id, i + 1])),
    gists: Object.fromEntries(sides.map((q) => [q.id, q.gist])),
  };
}

/** A paper lesson's citation, link and "Paper at a glance" (null until written), or null for any other lesson. */
export function lessonPaperInfo(repo: Repo, lessonId: string): { citation: string; url: string; glance: string | null } | null {
  const paper = repo.lessonPaper(lessonId);
  if (!paper) return null;
  return { citation: citation(paper), url: paper.url, glance: repo.getExtras(lessonId)?.glance || null };
}

/** A repo lesson's citation, link to the pinned commit and "Codebase at a glance" (null until written), or null for any other lesson. */
export function lessonRepoInfo(repo: Repo, lessonId: string): { citation: string; url: string; glance: string | null } | null {
  const r = repo.lessonRepo(lessonId);
  if (!r) return null;
  return {
    citation: `${r.owner}/${r.name} at ${r.sha.slice(0, 12)}`,
    url: `https://github.com/${r.owner}/${r.name}/tree/${r.sha}`,
    glance: repo.getExtras(lessonId)?.glance || null,
  };
}
