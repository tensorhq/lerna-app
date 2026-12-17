import type { FileKind } from './files/kinds';
/** `id` is stable across plan edits (notes are keyed on it); the step number is its position. */
export type OutlineStep = { id: string; title: string; done: boolean };
/** A span of a teacher message (offsets into `Message.content`) that belongs to one outline step. */
export type Segment = { stepId: string; start: number; end: number };
export type Lesson = { id: string; title: string; outline: OutlineStep[]; currentStep: number;
  claudeSessionId: string | null; createdAt: number; updatedAt: number;
  /** The book this lesson is a chapter of, and its place there (ascending; gaps allowed). */
  bookId: string; positionInBook: number };
/** A subject; its lessons are its chapters. Exactly one book is the Journal (rename-only). */
export type Book = { id: string; title: string; position: number; createdAt: number; isJournal: boolean };
export type Message = { id: string; lessonId: string; seq: number; role: 'user' | 'teacher';
  content: string /* shown in UI */; sentContent: string | null /* user turns: exactly what the model got */;
  /** Teacher turns: which step each part of `content` belongs to. Null for user and legacy messages. */
  segments: Segment[] | null;
  /** Teacher turns: files the reply changed in an editable code folder. Null when none. */
  changedFiles: string[] | null;
  createdAt: number };
export type MessageAnchor = { messageId: string; exact: string; prefix: string; suffix: string };
export type PaperAnchor = { kind: 'paper'; paperId: string; page: number; exact: string; prefix: string; suffix: string };
export type CodeAnchor = { kind: 'code'; repoId: string; path: string; startLine: number; endLine: number; exact: string; prefix: string; suffix: string };
export type Anchor = MessageAnchor | PaperAnchor | CodeAnchor;
export const isCodeAnchor = (a: Anchor): a is CodeAnchor => 'kind' in a && a.kind === 'code';
export const isMessageAnchor = (a: Anchor): a is MessageAnchor => 'messageId' in a;
export const isPaperAnchor = (a: Anchor): a is PaperAnchor => 'kind' in a && a.kind === 'paper';
export type PaperMeta = { id: string; arxivId: string; version: number; title: string; authors: string[];
  published: string; abstract: string; url: string };
/** `origin: 'file'` papers come from a local PDF: arxivId '' and version 0. */
export type Paper = PaperMeta & { hasSource: boolean; pages: number; fetchedAt: number;
  origin: 'arxiv' | 'file'; fileName: string | null };
/** A file a reader added to a lesson. `machines` lists where a copy is placed. */
export type LessonFile = { name: string; size: number; kind: FileKind; sha256: string; sourcePath: string | null;
  addedAt: number; machines: string[] };
export type PinState = 'open' | 'collapsed' | 'closed';
export type Delivery = 'none' | 'question_only' | 'gist';
export type SideQuestion = { id: string; lessonId: string; anchor: Anchor; question: string;
  state: PinState; status: 'answering' | 'done' | 'error'; claudeSessionId: string | null;
  gist: string | null; delivery: Delivery; createdAt: number;
  /** The outline step the question was asked in (set for questions pinned on a paper). */
  stepId: string | null };
export type SideTurn = { id: string; sideQuestionId: string; seq: number; role: 'user' | 'assistant'; content: string;
  /** Answers: files the answer changed in an editable code folder. Null when none. */
  changedFiles: string[] | null };
/** A code folder attached to a lesson: an absolute real path on the machine where Claude runs. */
export type Folder = {
  path: string;
  writable: boolean;
  /** Set in folder lists: not passed to Claude now (checked on the other machine, or gone). */
  unavailable?: boolean;
  /** The repo's clone: always read-only, can't be removed (see repo.replaceFolders). */
  locked?: boolean;
};
/** A GitHub repository cloned on the machine where Claude runs; `id` is `<owner>__<repo>@<sha12>`. */
export type Repo = { id: string; machine: string; owner: string; name: string; ref: string | null; sha: string;
  subpath: string; dir: string; description: string; language: string | null; defaultBranch: string;
  sizeKb: number; url: string; clonedAt: number };
/** One outline step's notes. `generation` increments on every write (optimistic concurrency). */
export type Note = { lessonId: string; stepId: string; body: string; margins: Record<string, string>;
  status: 'draft' | 'final'; basedOn: string; generation: number; updatedAt: number };
/** A chapter's end matter (Markdown), written from its notes. `basedOn` hashes the notes it was written from. */
export type ChapterExtras = { lessonId: string; keyIdeas: string; review: string; glance: string; basedOn: string;
  generation: number; updatedAt: number };
/** Where the reader left a lesson: a message plus a 0-1 fraction of its height, and the open mode (a paper lesson: the PDF position; a repo lesson: the open file and its top line). */
export type LessonView = { messageId: string | null; offset: number; mode: 'lesson' | 'notes';
  seenMessageId: string | null; paperPage: number | null; paperOffset: number;
  repoPath: string | null; repoLine: number | null; updatedAt: number };
