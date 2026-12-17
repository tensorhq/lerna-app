import crypto from 'node:crypto';
import fs from 'node:fs';
import { machineOf, type Db } from './db';
import type { CellRef, CellStatus, CodeCell, Install, LessonPackage, RunOutput } from '../run/types';
import type { Anchor, Book, ChapterExtras, Folder, Lesson, LessonFile, LessonView, Message, Note, OutlineStep, Paper, Repo as RepoRow, Segment, SideQuestion, SideTurn } from '../types';

type Row = Record<string, any>;

const lessonOf = (r: Row): Lesson => ({
  id: r.id, title: r.title, outline: JSON.parse(r.outline) as OutlineStep[], currentStep: r.current_step,
  claudeSessionId: r.claude_session_id, createdAt: r.created_at, updatedAt: r.updated_at,
  bookId: r.book_id, positionInBook: r.position_in_book,
});
const bookOf = (r: Row): Book => ({
  id: r.id, title: r.title, position: r.position, createdAt: r.created_at, isJournal: r.is_journal === 1,
});
const messageOf = (r: Row): Message => ({
  id: r.id, lessonId: r.lesson_id, seq: r.seq, role: r.role, content: r.content,
  sentContent: r.sent_content, segments: r.segments == null ? null : JSON.parse(r.segments) as Segment[],
  changedFiles: r.changed_files == null ? null : JSON.parse(r.changed_files) as string[],
  createdAt: r.created_at,
});
const sideOf = (r: Row): SideQuestion => ({
  id: r.id, lessonId: r.lesson_id, anchor: JSON.parse(r.anchor) as Anchor, question: r.question,
  state: r.state, status: r.status, claudeSessionId: r.claude_session_id, gist: r.gist,
  delivery: r.delivery, createdAt: r.created_at, stepId: r.step_id ?? null,
});
const turnOf = (r: Row): SideTurn => ({
  id: r.id, sideQuestionId: r.side_question_id, seq: r.seq, role: r.role, content: r.content,
  changedFiles: r.changed_files == null ? null : JSON.parse(r.changed_files) as string[],
});
const filesJson = (f?: string[] | null) => (f && f.length ? JSON.stringify(f) : null);

const paperOf = (r: Row): Paper => ({
  id: r.id, arxivId: r.arxiv_id, version: r.version, title: r.title, authors: JSON.parse(r.authors) as string[],
  published: r.published, abstract: r.abstract, url: r.url, hasSource: r.has_source === 1, pages: r.pages,
  fetchedAt: r.fetched_at, origin: r.origin === 'file' ? 'file' : 'arxiv', fileName: r.file_name ?? null,
});

const lessonFileOf = (r: Row): LessonFile => ({
  name: r.name, size: r.size, kind: r.kind, sha256: r.sha256, sourcePath: r.source_path ?? null, addedAt: r.added_at,
  machines: JSON.parse(r.machines) as string[],
});

const repoOf = (r: Row): RepoRow => ({
  id: r.id, machine: r.machine, owner: r.owner, name: r.name, ref: r.ref ?? null, sha: r.sha, subpath: r.subpath,
  dir: r.dir, description: r.description ?? '', language: r.language ?? null, defaultBranch: r.default_branch ?? '',
  sizeKb: r.size_kb ?? 0, url: r.url, clonedAt: r.cloned_at,
});

const noteOf = (r: Row): Note => ({
  lessonId: r.lesson_id, stepId: r.step_id, body: r.body ?? '', margins: JSON.parse(r.margins ?? '{}') as Record<string, string>,
  status: r.status === 'final' ? 'final' : 'draft', basedOn: r.based_on ?? '', generation: r.generation,
  updatedAt: r.updated_at ?? 0,
});

export type LessonEnvRow = {
  machine: string; dir: string; cwd: string; kind: 'managed' | 'folder' | 'project'; linked: boolean; createdAt: number;
};

const json = <T>(s: string | null | undefined): T | null => (s == null ? null : JSON.parse(s) as T);
const cellOf = (r: Row): CodeCell => ({
  lessonId: r.lesson_id, kind: r.kind, messageId: r.message_id, index: r.block_index, originalHash: r.original_hash,
  editedCode: r.edited_code, lastCode: r.last_code, output: json<RunOutput[]>(r.output), status: r.status as CellStatus | null,
  durationMs: r.duration_ms, installs: json<Install[]>(r.installs), ranAt: r.ran_at, reported: r.reported === 1,
});
const packageOf = (r: Row): LessonPackage => ({
  pkg: r.pkg, version: r.version, auto: r.auto === 1, reason: r.reason, addedAt: r.added_at,
});

const extrasOf = (r: Row): ChapterExtras => ({
  lessonId: r.lesson_id, keyIdeas: r.key_ideas ?? '', review: r.review ?? '', glance: r.glance ?? '', basedOn: r.based_on ?? '',
  generation: r.generation, updatedAt: r.updated_at ?? 0,
});

type LessonPatch = Partial<Pick<Lesson, 'title' | 'outline' | 'currentStep' | 'claudeSessionId'>>;
type SidePatch = Partial<Pick<SideQuestion, 'state' | 'status' | 'claudeSessionId' | 'gist' | 'delivery'>>;

export function createRepo(db: Db) {
  const now = () => Date.now();
  const getLesson = (id: string): Lesson | null => {
    const r = db.prepare('SELECT * FROM lessons WHERE id = ?').get(id) as Row | undefined;
    return r ? lessonOf(r) : null;
  };
  const getBook = (id: string): Book | null => {
    const r = db.prepare('SELECT * FROM books WHERE id = ?').get(id) as Row | undefined;
    return r ? bookOf(r) : null;
  };
  /** The Journal book (created by the v3 migration; always exists). */
  const journal = (): Book => bookOf(db.prepare('SELECT * FROM books WHERE is_journal = 1 ORDER BY rowid LIMIT 1').get() as Row);
  const nextPosition = (bookId: string): number =>
    (db.prepare('SELECT COALESCE(MAX(position_in_book) + 1, 0) AS n FROM lessons WHERE book_id = ?').get(bookId) as { n: number }).n;
  const listBookLessons = (bookId: string): Lesson[] =>
    (db.prepare('SELECT * FROM lessons WHERE book_id = ? ORDER BY position_in_book, created_at, rowid').all(bookId) as Row[]).map(lessonOf);
  const getSetting = (key: string): string | null =>
    (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined)?.value ?? null;
  const folderOf = (r: Row): Folder => (r.locked === 1 ? { path: r.path, writable: false, locked: true } : { path: r.path, writable: r.writable === 1 });
  const folderRows = (lessonId: string) =>
    db.prepare('SELECT path, writable, machine, locked FROM lesson_folders WHERE lesson_id = ? ORDER BY added_at, rowid').all(lessonId) as Row[];
  const listFolders = (lessonId: string): Folder[] => folderRows(lessonId).map((r) => folderOf(r));
  /**
   * A folder can be used when it was checked on the machine Claude runs on now and, on this computer,
   * is still a directory. (Over SSH nothing is re-checked per run; saving the list re-checks it.)
   */
  const usable = (r: Row, machine: string): boolean => {
    if (r.machine !== machine) return false;
    if (machine !== 'local') return true;
    try { return fs.statSync(r.path).isDirectory(); } catch { return false; }
  };
  const machine = () => machineOf(getSetting);
  /** Forgets the lesson's and its side questions' Claude sessions: the next turn rebuilds from the transcript. */
  const dropSessions = (lessonId: string): void => {
    db.prepare('UPDATE lessons SET claude_session_id = NULL WHERE id = ?').run(lessonId);
    db.prepare('UPDATE side_questions SET claude_session_id = NULL WHERE lesson_id = ?').run(lessonId);
  };
  const getSide = (id: string): SideQuestion | null => {
    const r = db.prepare('SELECT * FROM side_questions WHERE id = ?').get(id) as Row | undefined;
    return r ? sideOf(r) : null;
  };

  return {
    /** Adds a lesson as the last chapter of `bookId` (Journal when omitted). Throws if the book is unknown. */
    createLesson(title: string, bookId?: string): Lesson {
      const id = crypto.randomUUID();
      const t = now();
      db.transaction(() => {
        const book = bookId === undefined ? journal() : getBook(bookId);
        if (!book) throw new RangeError('Book not found');
        db.prepare('INSERT INTO lessons (id, title, outline, current_step, created_at, updated_at, book_id, position_in_book) VALUES (?, ?, ?, 0, ?, ?, ?, ?)')
          .run(id, title, '[]', t, t, book.id, nextPosition(book.id));
      })();
      return getLesson(id)!;
    },
    getLesson,
    getBook,
    journal,
    /** Books in their order, Journal last. */
    listBooks(): Book[] {
      return (db.prepare('SELECT * FROM books ORDER BY is_journal, position, created_at, rowid').all() as Row[]).map(bookOf);
    },
    createBook(title: string): Book {
      const id = crypto.randomUUID();
      db.prepare('INSERT INTO books (id, title, position, created_at, is_journal) VALUES (?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM books), ?, 0)')
        .run(id, title, now());
      return getBook(id)!;
    },
    renameBook(id: string, title: string): Book | null {
      db.prepare('UPDATE books SET title = ? WHERE id = ?').run(title, id);
      return getBook(id);
    },
    /** Moves the book's chapters, in order, to the end of Journal, then deletes it. False if unknown; throws on Journal. */
    deleteBook(id: string): boolean {
      return db.transaction(() => {
        const book = getBook(id);
        if (!book) return false;
        if (book.isJournal) throw new RangeError('Journal cannot be deleted');
        const j = journal().id;
        let pos = nextPosition(j);
        const move = db.prepare('UPDATE lessons SET book_id = ?, position_in_book = ? WHERE id = ?');
        for (const l of listBookLessons(id)) move.run(j, pos++, l.id);
        db.prepare('DELETE FROM books WHERE id = ?').run(id);
        return true;
      })();
    },
    listBookLessons,
    /** Makes the lesson the last chapter of `bookId` (no change if it is already there). Null if either is unknown. */
    moveLesson(lessonId: string, bookId: string): Lesson | null {
      return db.transaction(() => {
        const l = getLesson(lessonId);
        if (!l || !getBook(bookId)) return null;
        if (l.bookId === bookId) return l;
        db.prepare('UPDATE lessons SET book_id = ?, position_in_book = ? WHERE id = ?').run(bookId, nextPosition(bookId), lessonId);
        return getLesson(lessonId);
      })();
    },
    /** Sets the chapter order. `lessonIds` must be exactly the book's lessons (RangeError otherwise). */
    reorderBook(bookId: string, lessonIds: string[]): void {
      db.transaction(() => {
        const have = listBookLessons(bookId).map((l) => l.id);
        const given = new Set(lessonIds);
        if (given.size !== lessonIds.length || have.length !== lessonIds.length || !have.every((id) => given.has(id)))
          throw new RangeError("lessonIds must be exactly the book's lessons");
        const set = db.prepare('UPDATE lessons SET position_in_book = ? WHERE id = ?');
        lessonIds.forEach((id, i) => set.run(i, id));
      })();
    },
    getSetting,
    setSetting(key: string, value: string): void {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
    },
    /** The book new lessons default to: the last one used, else Journal (also when that book was deleted). */
    lastBook(): Book {
      const id = getSetting('last_book');
      return (id && getBook(id)) || journal();
    },
    listLessons(): Lesson[] {
      return (db.prepare('SELECT * FROM lessons ORDER BY updated_at DESC, created_at DESC, rowid DESC').all() as Row[]).map(lessonOf);
    },
    updateLesson(id: string, patch: LessonPatch): Lesson | null {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (patch.title !== undefined) { sets.push('title = ?'); vals.push(patch.title); }
      if (patch.outline !== undefined) { sets.push('outline = ?'); vals.push(JSON.stringify(patch.outline)); }
      if (patch.currentStep !== undefined) { sets.push('current_step = ?'); vals.push(patch.currentStep); }
      if (patch.claudeSessionId !== undefined) { sets.push('claude_session_id = ?'); vals.push(patch.claudeSessionId); }
      sets.push('updated_at = ?'); vals.push(now());
      db.prepare(`UPDATE lessons SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
      return getLesson(id);
    },
    addMessage(lessonId: string, role: Message['role'], content: string, sentContent?: string, segments?: Segment[] | null, changedFiles?: string[] | null): Message {
      const id = crypto.randomUUID();
      const t = now();
      db.transaction(() => {
        const { n } = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM messages WHERE lesson_id = ?').get(lessonId) as { n: number };
        db.prepare('INSERT INTO messages (id, lesson_id, seq, role, content, sent_content, segments, changed_files, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, lessonId, n, role, content, sentContent ?? null, segments ? JSON.stringify(segments) : null, filesJson(changedFiles), t);
        db.prepare('UPDATE lessons SET updated_at = ? WHERE id = ?').run(t, lessonId);
      })();
      return messageOf(db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row);
    },
    /** Rewrites what the model receives for a user turn (a retried turn is rebuilt fresh). */
    setSentContent(messageId: string, sentContent: string): void {
      db.prepare('UPDATE messages SET sent_content = ? WHERE id = ?').run(sentContent, messageId);
    },
    /** Replaces a teacher message's step segments (legacy assignment). */
    setSegments(messageId: string, segments: Segment[]): void {
      db.prepare('UPDATE messages SET segments = ? WHERE id = ?').run(JSON.stringify(segments), messageId);
    },
    listMessages(lessonId: string): Message[] {
      return (db.prepare('SELECT * FROM messages WHERE lesson_id = ? ORDER BY seq').all(lessonId) as Row[]).map(messageOf);
    },
    createSideQuestion(lessonId: string, anchor: Anchor, question: string, stepId: string | null = null): SideQuestion {
      const id = crypto.randomUUID();
      db.prepare("INSERT INTO side_questions (id, lesson_id, anchor, question, state, status, delivery, created_at, step_id) VALUES (?, ?, ?, ?, 'open', 'answering', 'none', ?, ?)")
        .run(id, lessonId, JSON.stringify(anchor), question, now(), stepId);
      return getSide(id)!;
    },
    updateSideQuestion(id: string, patch: SidePatch): SideQuestion | null {
      const cols = { state: 'state', status: 'status', claudeSessionId: 'claude_session_id', gist: 'gist', delivery: 'delivery' } as const;
      const sets: string[] = [];
      const vals: unknown[] = [];
      for (const k of Object.keys(cols) as (keyof typeof cols)[]) {
        if (patch[k] !== undefined) { sets.push(`${cols[k]} = ?`); vals.push(patch[k]); }
      }
      if (sets.length) db.prepare(`UPDATE side_questions SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
      return getSide(id);
    },
    /** Side questions left 'answering' by a previous process can never finish: mark them failed. */
    failInterruptedSideQuestions(): number {
      return db.prepare("UPDATE side_questions SET status = 'error' WHERE status = 'answering'").run().changes;
    },
    listSideQuestions(lessonId: string): SideQuestion[] {
      return (db.prepare('SELECT * FROM side_questions WHERE lesson_id = ? ORDER BY created_at, rowid').all(lessonId) as Row[]).map(sideOf);
    },
    addSideTurn(sideQuestionId: string, role: SideTurn['role'], content: string, changedFiles?: string[] | null): SideTurn {
      const id = crypto.randomUUID();
      db.transaction(() => {
        const { n } = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM side_turns WHERE side_question_id = ?').get(sideQuestionId) as { n: number };
        db.prepare('INSERT INTO side_turns (id, side_question_id, seq, role, content, changed_files) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, sideQuestionId, n, role, content, filesJson(changedFiles));
      })();
      return turnOf(db.prepare('SELECT * FROM side_turns WHERE id = ?').get(id) as Row);
    },
    listSideTurns(sideQuestionId: string): SideTurn[] {
      return (db.prepare('SELECT * FROM side_turns WHERE side_question_id = ? ORDER BY seq').all(sideQuestionId) as Row[]).map(turnOf);
    },
    /** The lesson's code folders, in the order they were attached. */
    listFolders,
    /** The folders Claude may be given now (see `usable`): what runs and the folders note use. */
    usableFolders(lessonId: string): Folder[] {
      const m = machine();
      return folderRows(lessonId).filter((r) => usable(r, m)).map((r) => folderOf(r));
    },
    /** Every folder, with `unavailable` set for those not passed to Claude now (for the folder list). */
    folderStatus(lessonId: string): Folder[] {
      const m = machine();
      return folderRows(lessonId).map((r) => ({ ...folderOf(r), unavailable: !usable(r, m) }));
    },
    /**
     * Drops the lesson's and its side questions' Claude sessions (made with another tool set or folder list);
     * replaceFolders does this on a change, the files service when a folder or the files folder appears.
     */
    dropSessions,
    /** Adds a folder checked on the machine Claude runs on now. */
    addFolder(lessonId: string, path: string, writable = false): void {
      db.prepare('INSERT INTO lesson_folders (lesson_id, path, writable, added_at, machine) VALUES (?, ?, ?, ?, ?) ON CONFLICT (lesson_id, path) DO UPDATE SET writable = excluded.writable, machine = excluded.machine')
        .run(lessonId, path, writable ? 1 : 0, now(), machine());
    },
    setWritable(lessonId: string, path: string, writable: boolean): void {
      db.prepare('UPDATE lesson_folders SET writable = ? WHERE lesson_id = ? AND path = ? AND locked = 0').run(writable ? 1 : 0, lessonId, path);
    },
    removeFolder(lessonId: string, path: string): void {
      db.prepare('DELETE FROM lesson_folders WHERE lesson_id = ? AND path = ? AND locked = 0').run(lessonId, path);
    },
    /**
     * Makes `folders` the lesson's folders (kept ones keep their place). When anything changed, the lesson's
     * and its side questions' Claude sessions are dropped: they were made with the old tool set, and the
     * next turn rebuilds from the transcript. The folders are tagged with the machine Claude runs on now
     * (they were just checked there), except stored ones in `unchecked`, which keep their tag. Returns
     * whether anything changed.
     */
    replaceFolders(lessonId: string, requested: Folder[], unchecked: Set<string> = new Set()): boolean {
      return db.transaction(() => {
        const m = machine();
        const before = folderRows(lessonId);
        // The repo's clone stays, read-only, whatever was asked (re-added from the lesson's repo if missing).
        const locked = new Map<string, string>();
        for (const r of before) if (r.locked === 1) locked.set(r.path, r.machine);
        const lr = db.prepare('SELECT r.dir, r.machine FROM lesson_repos lr JOIN repos r ON r.id = lr.repo_id AND r.machine = lr.machine WHERE lr.lesson_id = ?').get(lessonId) as Row | undefined;
        if (lr && !locked.has(lr.dir)) locked.set(lr.dir, lr.machine);
        const folders: Folder[] = [...requested.filter((f) => !locked.has(f.path)), ...[...locked.keys()].map((p) => ({ path: p, writable: false, locked: true }))];
        const was = new Map(before.map((r) => [r.path as string, r.machine as string | null]));
        // A stored folder kept without a check (it is unavailable now) keeps the machine it was checked on.
        const tag = (p: string) => (locked.has(p) ? locked.get(p)! : unchecked.has(p) && was.has(p) ? was.get(p)! : m);
        const key = (fs: { path: string; writable: boolean; machine: string | null }[]) =>
          JSON.stringify([...fs].map((f) => [f.path, f.writable, f.machine]).sort());
        if (key(before.map((r) => ({ path: r.path, writable: r.writable === 1, machine: r.machine }))) === key(folders.map((f) => ({ ...f, machine: tag(f.path) })))) return false;
        const want = new Map(folders.map((f) => [f.path, f.writable]));
        for (const f of before) if (!want.has(f.path)) db.prepare('DELETE FROM lesson_folders WHERE lesson_id = ? AND path = ?').run(lessonId, f.path);
        const add = db.prepare('INSERT INTO lesson_folders (lesson_id, path, writable, added_at, machine) VALUES (?, ?, ?, ?, ?) ON CONFLICT (lesson_id, path) DO UPDATE SET writable = excluded.writable, machine = excluded.machine');
        const lock = db.prepare('UPDATE lesson_folders SET locked = 1, writable = 0 WHERE lesson_id = ? AND path = ?');
        const t = now();
        folders.forEach((f, i) => { add.run(lessonId, f.path, f.writable ? 1 : 0, t + i, tag(f.path)); if (locked.has(f.path)) lock.run(lessonId, f.path); });
        dropSessions(lessonId);
        return true;
      })();
    },
    getNotes(lessonId: string): Note[] {
      return (db.prepare('SELECT * FROM notes WHERE lesson_id = ? ORDER BY rowid').all(lessonId) as Row[]).map(noteOf);
    },
    /**
     * Writes a step's note only if its stored generation (0 when absent) equals `expectGeneration`;
     * the stored generation becomes `expectGeneration + 1` (`n.generation` is ignored). False when a
     * newer write got there first.
     */
    putNote(n: Omit<Note, 'updatedAt'>, expectGeneration: number): boolean {
      return db.transaction(() => {
        const r = db.prepare('SELECT generation FROM notes WHERE lesson_id = ? AND step_id = ?').get(n.lessonId, n.stepId) as Row | undefined;
        if ((r?.generation ?? 0) !== expectGeneration) return false;
        db.prepare(`INSERT INTO notes (lesson_id, step_id, body, margins, status, based_on, generation, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (lesson_id, step_id) DO UPDATE SET body = excluded.body, margins = excluded.margins,
            status = excluded.status, based_on = excluded.based_on, generation = excluded.generation,
            updated_at = excluded.updated_at`)
          .run(n.lessonId, n.stepId, n.body, JSON.stringify(n.margins), n.status, n.basedOn, expectGeneration + 1, now());
        return true;
      })();
    },
    getExtras(lessonId: string): ChapterExtras | null {
      const r = db.prepare('SELECT * FROM chapter_extras WHERE lesson_id = ?').get(lessonId) as Row | undefined;
      return r ? extrasOf(r) : null;
    },
    /** Like putNote: writes only if the stored generation (0 when absent) equals `expectGeneration`. */
    putExtras(e: Pick<ChapterExtras, 'lessonId' | 'keyIdeas' | 'review' | 'basedOn'> & { glance?: string }, expectGeneration: number): boolean {
      return db.transaction(() => {
        const r = db.prepare('SELECT generation FROM chapter_extras WHERE lesson_id = ?').get(e.lessonId) as Row | undefined;
        if ((r?.generation ?? 0) !== expectGeneration) return false;
        db.prepare(`INSERT INTO chapter_extras (lesson_id, key_ideas, review, glance, based_on, generation, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (lesson_id) DO UPDATE SET key_ideas = excluded.key_ideas, review = excluded.review,
            glance = excluded.glance, based_on = excluded.based_on, generation = excluded.generation, updated_at = excluded.updated_at`)
          .run(e.lessonId, e.keyIdeas, e.review, e.glance ?? '', e.basedOn, expectGeneration + 1, now());
        return true;
      })();
    },
    getView(lessonId: string): LessonView | null {
      const r = db.prepare('SELECT message_id, pos_offset, mode, seen_message_id, paper_page, paper_offset, repo_path, repo_line, updated_at FROM lesson_views WHERE lesson_id = ?')
        .get(lessonId) as { message_id: string | null; pos_offset: number; mode: 'lesson' | 'notes'; seen_message_id: string | null;
          paper_page: number | null; paper_offset: number; repo_path: string | null; repo_line: number | null; updated_at: number } | undefined;
      return r ? { messageId: r.message_id, offset: r.pos_offset, mode: r.mode, seenMessageId: r.seen_message_id,
        paperPage: r.paper_page, paperOffset: r.paper_offset, repoPath: r.repo_path, repoLine: r.repo_line, updatedAt: r.updated_at } : null;
    },
    /** `paperPage`/`paperOffset`/`repoPath`/`repoLine` undefined means keep what is stored (null clears it). */
    putView(lessonId: string, v: Omit<LessonView, 'updatedAt' | 'paperPage' | 'paperOffset' | 'repoPath' | 'repoLine'>
      & { paperPage?: number | null; paperOffset?: number; repoPath?: string | null; repoLine?: number | null }): void {
      db.prepare(`INSERT INTO lesson_views (lesson_id, message_id, pos_offset, mode, seen_message_id, paper_page, paper_offset, repo_path, repo_line, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(lesson_id) DO UPDATE SET message_id = excluded.message_id, pos_offset = excluded.pos_offset,
          mode = excluded.mode, seen_message_id = excluded.seen_message_id,
          paper_page = CASE WHEN ? THEN excluded.paper_page ELSE paper_page END,
          paper_offset = CASE WHEN ? THEN excluded.paper_offset ELSE paper_offset END,
          repo_path = CASE WHEN ? THEN excluded.repo_path ELSE repo_path END,
          repo_line = CASE WHEN ? THEN excluded.repo_line ELSE repo_line END, updated_at = excluded.updated_at`)
        .run(lessonId, v.messageId, v.offset, v.mode, v.seenMessageId, v.paperPage ?? null, v.paperOffset ?? 0, v.repoPath ?? null, v.repoLine ?? null, now(),
          v.paperPage !== undefined ? 1 : 0, v.paperOffset !== undefined ? 1 : 0, v.repoPath !== undefined ? 1 : 0, v.repoLine !== undefined ? 1 : 0);
    },
    putPaper(p: Paper): void {
      db.prepare(`INSERT INTO papers (id, arxiv_id, version, title, authors, published, abstract, url, has_source, pages, fetched_at, origin, file_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET arxiv_id = excluded.arxiv_id, version = excluded.version, title = excluded.title,
          authors = excluded.authors, published = excluded.published, abstract = excluded.abstract, url = excluded.url,
          has_source = excluded.has_source, pages = excluded.pages, fetched_at = excluded.fetched_at,
          origin = excluded.origin, file_name = excluded.file_name`)
        .run(p.id, p.arxivId, p.version, p.title, JSON.stringify(p.authors), p.published, p.abstract, p.url,
          p.hasSource ? 1 : 0, p.pages, p.fetchedAt, p.origin, p.fileName);
    },
    getPaper(id: string): Paper | null {
      const r = db.prepare('SELECT * FROM papers WHERE id = ?').get(id) as Row | undefined;
      return r ? paperOf(r) : null;
    },
    latestStoredPaper(arxivId: string): Paper | null {
      const r = db.prepare('SELECT * FROM papers WHERE arxiv_id = ? ORDER BY version DESC LIMIT 1').get(arxivId) as Row | undefined;
      return r ? paperOf(r) : null;
    },
    setLessonPaper(lessonId: string, paperId: string): void {
      db.prepare('INSERT INTO lesson_papers (lesson_id, paper_id) VALUES (?, ?) ON CONFLICT(lesson_id) DO UPDATE SET paper_id = excluded.paper_id')
        .run(lessonId, paperId);
    },
    lessonPaper(lessonId: string): Paper | null {
      const r = db.prepare('SELECT p.* FROM papers p JOIN lesson_papers lp ON lp.paper_id = p.id WHERE lp.lesson_id = ?').get(lessonId) as Row | undefined;
      return r ? paperOf(r) : null;
    },
    addLessonFile(lessonId: string, f: Omit<LessonFile, 'addedAt'>): LessonFile {
      const addedAt = now();
      db.transaction(() => {
        db.prepare(`INSERT INTO lesson_files (lesson_id, name, size, kind, sha256, source_path, added_at, machines)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(lessonId, f.name, f.size, f.kind, f.sha256, f.sourcePath, addedAt, JSON.stringify(f.machines));
        db.prepare("INSERT INTO lesson_file_notes (lesson_id, action, name) VALUES (?, 'added', ?)").run(lessonId, f.name);
      })();
      return { ...f, addedAt };
    },
    /** Notes that the lesson's files folder appeared or went away: sessions are dropped before the next run. */
    markFilesStale(lessonId: string): void {
      db.prepare('UPDATE lessons SET files_stale = 1 WHERE id = ?').run(lessonId);
    },
    /** Whether markFilesStale was called since the last take; clears it. */
    takeFilesStale(lessonId: string): boolean {
      return db.prepare('UPDATE lessons SET files_stale = 0 WHERE id = ? AND files_stale = 1').run(lessonId).changes > 0;
    },
    listLessonFiles(lessonId: string): LessonFile[] {
      return (db.prepare('SELECT * FROM lesson_files WHERE lesson_id = ? ORDER BY added_at, rowid').all(lessonId) as Row[]).map(lessonFileOf);
    },
    /** Deletes the file. Its unsent `added` note is dropped; otherwise a `removed` note is queued. */
    removeLessonFile(lessonId: string, name: string): boolean {
      return db.transaction(() => {
        if (db.prepare('DELETE FROM lesson_files WHERE lesson_id = ? AND name = ?').run(lessonId, name).changes === 0) return false;
        const unsent = db.prepare("DELETE FROM lesson_file_notes WHERE lesson_id = ? AND name = ? AND action = 'added'").run(lessonId, name);
        if (unsent.changes === 0) db.prepare("INSERT INTO lesson_file_notes (lesson_id, action, name) VALUES (?, 'removed', ?)").run(lessonId, name);
        return true;
      })();
    },
    markFileOn(lessonId: string, name: string, machine: string): void {
      const r = db.prepare('SELECT machines FROM lesson_files WHERE lesson_id = ? AND name = ?').get(lessonId, name) as Row | undefined;
      if (!r) return;
      const machines = JSON.parse(r.machines) as string[];
      if (machines.includes(machine)) return;
      db.prepare('UPDATE lesson_files SET machines = ? WHERE lesson_id = ? AND name = ?').run(JSON.stringify([...machines, machine]), lessonId, name);
    },
    fileNotes(lessonId: string): { seq: number; action: 'added' | 'removed'; name: string }[] {
      return db.prepare('SELECT seq, action, name FROM lesson_file_notes WHERE lesson_id = ? ORDER BY seq').all(lessonId) as
        { seq: number; action: 'added' | 'removed'; name: string }[];
    },
    clearFileNotes(lessonId: string, upToSeq: number): void {
      db.prepare('DELETE FROM lesson_file_notes WHERE lesson_id = ? AND seq <= ?').run(lessonId, upToSeq);
    },
    putRepo(r: RepoRow): void {
      db.prepare(`INSERT INTO repos (id, machine, owner, name, ref, sha, subpath, dir, description, language, default_branch, size_kb, url, cloned_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id, machine) DO UPDATE SET owner = excluded.owner, name = excluded.name, ref = excluded.ref, sha = excluded.sha,
          subpath = excluded.subpath, dir = excluded.dir, description = excluded.description, language = excluded.language,
          default_branch = excluded.default_branch, size_kb = excluded.size_kb, url = excluded.url, cloned_at = excluded.cloned_at`)
        .run(r.id, r.machine, r.owner, r.name, r.ref, r.sha, r.subpath, r.dir, r.description, r.language, r.defaultBranch, r.sizeKb, r.url, r.clonedAt);
    },
    getRepo(id: string, machine: string): RepoRow | null {
      const r = db.prepare('SELECT * FROM repos WHERE id = ? AND machine = ?').get(id, machine) as Row | undefined;
      return r ? repoOf(r) : null;
    },
    /** Attaches the repo to the lesson, with its clone dir as a locked (read-only, unremovable) folder. */
    setLessonRepo(lessonId: string, r: RepoRow): void {
      db.transaction(() => {
        db.prepare('INSERT INTO lesson_repos (lesson_id, repo_id, machine, subpath, ref) VALUES (?, ?, ?, ?, ?) ON CONFLICT(lesson_id) DO UPDATE SET repo_id = excluded.repo_id, machine = excluded.machine, subpath = excluded.subpath, ref = excluded.ref')
          .run(lessonId, r.id, r.machine, r.subpath, r.ref);
        db.prepare('INSERT INTO lesson_folders (lesson_id, path, writable, added_at, machine, locked) VALUES (?, ?, 0, ?, ?, 1) ON CONFLICT (lesson_id, path) DO UPDATE SET writable = 0, locked = 1, machine = excluded.machine')
          .run(lessonId, r.dir, now(), r.machine);
      })();
    },
    /** The lesson's repo; `available` when it was cloned on the machine Claude runs on now. */
    lessonRepo(lessonId: string): (RepoRow & { available: boolean }) | null {
      const r = db.prepare('SELECT r.*, lr.subpath AS lr_subpath, lr.ref AS lr_ref FROM repos r JOIN lesson_repos lr ON lr.repo_id = r.id AND lr.machine = r.machine WHERE lr.lesson_id = ?').get(lessonId) as Row | undefined;
      return r ? { ...repoOf(r), subpath: r.lr_subpath, ref: r.lr_ref ?? null, available: r.machine === machine() } : null;
    },
    listCells(lessonId: string): CodeCell[] {
      return (db.prepare('SELECT * FROM code_cells WHERE lesson_id = ? ORDER BY message_id, block_index').all(lessonId) as Row[]).map(cellOf);
    },
    getCell(messageId: string, index: number): CodeCell | null {
      const r = db.prepare('SELECT * FROM code_cells WHERE message_id = ? AND block_index = ?').get(messageId, index) as Row | undefined;
      return r ? cellOf(r) : null;
    },
    /** Stores (or with null clears) the reader's edit of a block. */
    saveEdit(lessonId: string, ref: CellRef, originalHash: string, editedCode: string | null): CodeCell {
      db.prepare(`INSERT INTO code_cells (lesson_id, kind, message_id, block_index, original_hash, edited_code)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (message_id, block_index) DO UPDATE SET edited_code = excluded.edited_code, original_hash = excluded.original_hash`)
        .run(lessonId, ref.kind, ref.messageId, ref.index, originalHash, editedCode);
      return cellOf(db.prepare('SELECT * FROM code_cells WHERE message_id = ? AND block_index = ?').get(ref.messageId, ref.index) as Row);
    },
    startCell(lessonId: string, ref: CellRef, originalHash: string, code: string): void {
      db.prepare(`INSERT INTO code_cells (lesson_id, kind, message_id, block_index, original_hash, last_code, status, reported)
        VALUES (?, ?, ?, ?, ?, ?, 'running', 0)
        ON CONFLICT (message_id, block_index) DO UPDATE SET last_code = excluded.last_code, status = 'running', reported = 0,
          output = NULL, installs = NULL, duration_ms = NULL, ran_at = NULL, original_hash = excluded.original_hash`)
        .run(lessonId, ref.kind, ref.messageId, ref.index, originalHash, code);
    },
    finishCell(messageId: string, index: number, r: { status: CellStatus; output: RunOutput[]; durationMs: number; installs: Install[] }): void {
      db.prepare(`UPDATE code_cells SET status = ?, output = ?, duration_ms = ?, installs = ?, ran_at = ?
        WHERE message_id = ? AND block_index = ?`)
        .run(r.status, JSON.stringify(r.output), r.durationMs, JSON.stringify(r.installs), now(), messageId, index);
    },
    /** Called once at server build: a cell still `running` belongs to a process that no longer exists. */
    markInterruptedCells(): number {
      return db.prepare("UPDATE code_cells SET status = 'interrupted', ran_at = ? WHERE status = 'running'").run(now()).changes;
    },
    unreportedRuns(lessonId: string): CodeCell[] {
      return (db.prepare(`SELECT * FROM code_cells WHERE lesson_id = ? AND ran_at IS NOT NULL AND reported = 0
        AND (status IS NULL OR status != 'running') ORDER BY ran_at, rowid`).all(lessonId) as Row[]).map(cellOf);
    },
    markReported(messageId: string, index: number, ranAt: number): void {
      db.prepare('UPDATE code_cells SET reported = 1 WHERE message_id = ? AND block_index = ? AND ran_at = ?').run(messageId, index, ranAt);
    },
    getEnv(lessonId: string): LessonEnvRow | null {
      const r = db.prepare('SELECT * FROM lesson_env WHERE lesson_id = ?').get(lessonId) as Row | undefined;
      return r ? { machine: r.machine, dir: r.dir, cwd: r.cwd, kind: r.kind, linked: r.linked === 1, createdAt: r.created_at } : null;
    },
    putEnv(lessonId: string, e: Omit<LessonEnvRow, 'createdAt'> & { createdAt?: number }): void {
      db.prepare(`INSERT INTO lesson_env (lesson_id, machine, dir, cwd, kind, linked, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (lesson_id) DO UPDATE SET machine = excluded.machine, dir = excluded.dir, cwd = excluded.cwd,
          kind = excluded.kind, linked = excluded.linked`)
        .run(lessonId, e.machine, e.dir, e.cwd, e.kind, e.linked ? 1 : 0, e.createdAt ?? now());
    },
    /** Records a file Lerna created (absolute path) in a user folder. */
    addCreatedFile(lessonId: string, machine: string, absPath: string): void {
      db.prepare('INSERT OR IGNORE INTO lesson_created_files (lesson_id, machine, path) VALUES (?, ?, ?)').run(lessonId, machine, absPath);
    },
    /** Names of the files Lerna created directly in `dir`. */
    createdFiles(lessonId: string, machine: string, dir: string): string[] {
      const pre = `${dir.replace(/\/+$/, '')}/`;
      return (db.prepare('SELECT path FROM lesson_created_files WHERE lesson_id = ? AND machine = ?').all(lessonId, machine) as Row[])
        .map((r) => r.path as string).filter((p) => p.startsWith(pre) && !p.slice(pre.length).includes('/')).map((p) => p.slice(pre.length));
    },
    forgetCreatedFiles(lessonId: string, machine: string, dir: string): void {
      const pre = `${dir.replace(/\/+$/, '')}/`;
      for (const n of this.createdFiles(lessonId, machine, dir))
        db.prepare('DELETE FROM lesson_created_files WHERE lesson_id = ? AND machine = ? AND path = ?').run(lessonId, machine, pre + n);
    },
    deleteEnv(lessonId: string): void {
      db.prepare('DELETE FROM lesson_env WHERE lesson_id = ?').run(lessonId);
    },
    listPackages(lessonId: string, envDir: string): LessonPackage[] {
      return (db.prepare('SELECT * FROM lesson_packages WHERE lesson_id = ? AND env_dir = ? ORDER BY added_at, pkg').all(lessonId, envDir) as Row[]).map(packageOf);
    },
    putPackage(lessonId: string, envDir: string, p: LessonPackage): void {
      db.prepare(`INSERT INTO lesson_packages (lesson_id, env_dir, pkg, version, auto, reason, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (lesson_id, env_dir, pkg) DO UPDATE SET version = excluded.version, auto = excluded.auto,
          reason = excluded.reason, added_at = excluded.added_at`)
        .run(lessonId, envDir, p.pkg, p.version, p.auto ? 1 : 0, p.reason, p.addedAt);
    },
    deletePackages(lessonId: string, envDir: string): void {
      db.prepare('DELETE FROM lesson_packages WHERE lesson_id = ? AND env_dir = ?').run(lessonId, envDir);
    },
  };
}

export type Repo = ReturnType<typeof createRepo>;
