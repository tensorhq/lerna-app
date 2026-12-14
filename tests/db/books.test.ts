import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { createFakeRunner } from '@/lib/claude/runner';
import { createLessonService } from '@/lib/lesson/service';
import type { ClaudeEvent } from '@/lib/claude/stream';

describe('v3 migration', () => {
  it('files every existing lesson in Journal, ordered by creation', () => {
    // A v2 database as the owner has it: three lessons, inserted out of creation order.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-books-'));
    const file = path.join(dir, 'lerna.db');
    const raw = new Database(file);
    raw.exec(`
CREATE TABLE lessons (id TEXT PRIMARY KEY, title TEXT NOT NULL, outline TEXT NOT NULL DEFAULT '[]',
  current_step INTEGER NOT NULL DEFAULT 0, claude_session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE messages (id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, sent_content TEXT, created_at INTEGER NOT NULL,
  segments TEXT, UNIQUE (lesson_id, seq));
CREATE TABLE side_questions (id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL, anchor TEXT NOT NULL, question TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open', status TEXT NOT NULL DEFAULT 'answering', claude_session_id TEXT, gist TEXT,
  delivery TEXT NOT NULL DEFAULT 'none', created_at INTEGER NOT NULL);
CREATE TABLE side_turns (id TEXT PRIMARY KEY, side_question_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL,
  content TEXT NOT NULL, UNIQUE (side_question_id, seq));
CREATE TABLE notes (lesson_id TEXT NOT NULL, step_id TEXT NOT NULL, body TEXT, margins TEXT NOT NULL DEFAULT '{}',
  status TEXT, based_on TEXT, generation INTEGER NOT NULL DEFAULT 0, updated_at INTEGER, PRIMARY KEY (lesson_id, step_id));
PRAGMA user_version = 2;
`);
    const ins = raw.prepare('INSERT INTO lessons (id, title, outline, current_step, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)');
    ins.run('b', 'Second', '[]', 20, 99);
    ins.run('c', 'Third', '[]', 30, 10);
    ins.run('a', 'First', '[]', 10, 50);
    raw.close();

    const db = openDb(file);
    expect(db.pragma('user_version', { simple: true })).toBeGreaterThanOrEqual(3);
    const repo = createRepo(db);
    const books = repo.listBooks();
    expect(books).toHaveLength(1);
    expect(books[0]).toMatchObject({ title: 'Journal', isJournal: true });
    const lessons = repo.listBookLessons(books[0].id);
    expect(lessons.map((l) => l.id)).toEqual(['a', 'b', 'c']);
    expect(lessons.map((l) => l.positionInBook)).toEqual([0, 1, 2]);
    expect(lessons.every((l) => l.bookId === books[0].id)).toBe(true);
    const cols = (t: string) => (db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('books')).toEqual(['id', 'title', 'position', 'created_at', 'is_journal']);
    expect(cols('settings')).toEqual(['key', 'value']);
    expect(cols('chapter_extras')).toEqual(['lesson_id', 'key_ideas', 'review', 'based_on', 'generation', 'updated_at', 'glance']);
    db.close();

    const again = openDb(file);
    expect(createRepo(again).listBooks()).toHaveLength(1);
    again.close();
  });

  it('a fresh database has just Journal', () => {
    const repo = createRepo(openDb(':memory:'));
    expect(repo.listBooks().map((b) => [b.title, b.isJournal])).toEqual([['Journal', true]]);
  });
});

describe('books repo', () => {
  const setup = () => {
    const repo = createRepo(openDb(':memory:'));
    return { repo, journal: repo.journal() };
  };

  it('a new lesson goes at the end of its book (Journal by default)', () => {
    const { repo, journal } = setup();
    const dl = repo.createBook('Deep Learning');
    const a = repo.createLesson('A', dl.id);
    const b = repo.createLesson('B', dl.id);
    const j = repo.createLesson('J');
    expect([a.bookId, a.positionInBook, b.bookId, b.positionInBook]).toEqual([dl.id, 0, dl.id, 1]);
    expect(j.bookId).toBe(journal.id);
    expect(repo.listBookLessons(dl.id).map((l) => l.title)).toEqual(['A', 'B']);
  });

  it('lists books with Journal last', () => {
    const { repo } = setup();
    repo.createBook('One');
    repo.createBook('Two');
    expect(repo.listBooks().map((b) => b.title)).toEqual(['One', 'Two', 'Journal']);
  });

  it('deleting a book moves its lessons to the end of Journal, keeping their order', () => {
    const { repo, journal } = setup();
    const j1 = repo.createLesson('J1');
    const bk = repo.createBook('Rust');
    repo.createLesson('R1', bk.id);
    repo.createLesson('R2', bk.id);
    repo.reorderBook(bk.id, repo.listBookLessons(bk.id).map((l) => l.id).reverse());
    expect(repo.deleteBook(bk.id)).toBe(true);
    expect(repo.getBook(bk.id)).toBeNull();
    const js = repo.listBookLessons(journal.id);
    expect(js.map((l) => l.title)).toEqual(['J1', 'R2', 'R1']);
    expect(js[0].id).toBe(j1.id);
    expect(repo.deleteBook('nope')).toBe(false);
  });

  it('Journal cannot be deleted but can be renamed', () => {
    const { repo, journal } = setup();
    expect(() => repo.deleteBook(journal.id)).toThrow(/Journal/);
    expect(repo.renameBook(journal.id, 'Scratch')!.title).toBe('Scratch');
    expect(repo.journal().title).toBe('Scratch');
    expect(repo.renameBook('nope', 'x')).toBeNull();
  });

  it('moveLesson appends to the end of the target book', () => {
    const { repo, journal } = setup();
    const bk = repo.createBook('Rust');
    repo.createLesson('R1', bk.id);
    const j = repo.createLesson('J');
    const moved = repo.moveLesson(j.id, bk.id)!;
    expect([moved.bookId, moved.positionInBook]).toEqual([bk.id, 1]);
    expect(repo.listBookLessons(journal.id)).toEqual([]);
    expect(repo.moveLesson('nope', bk.id)).toBeNull();
    expect(repo.moveLesson(j.id, 'nope')).toBeNull();
    // Moving into the book it is already in keeps its place.
    expect(repo.moveLesson(j.id, bk.id)!.positionInBook).toBe(1);
  });

  it('reorderBook takes exactly the book\'s lessons', () => {
    const { repo } = setup();
    const bk = repo.createBook('Rust');
    const a = repo.createLesson('A', bk.id);
    const b = repo.createLesson('B', bk.id);
    const other = repo.createLesson('X');
    repo.reorderBook(bk.id, [b.id, a.id]);
    expect(repo.listBookLessons(bk.id).map((l) => l.title)).toEqual(['B', 'A']);
    expect(() => repo.reorderBook(bk.id, [a.id])).toThrow(RangeError);
    expect(() => repo.reorderBook(bk.id, [a.id, other.id])).toThrow(RangeError);
    expect(() => repo.reorderBook(bk.id, [a.id, a.id])).toThrow(RangeError);
    expect(() => repo.reorderBook(bk.id, [a.id, b.id, other.id])).toThrow(RangeError);
  });

  it('settings round-trip', () => {
    const { repo } = setup();
    expect(repo.getSetting('k')).toBeNull();
    repo.setSetting('k', 'v1');
    repo.setSetting('k', 'v2');
    expect(repo.getSetting('k')).toBe('v2');
  });
});

describe('startLesson and last_book', () => {
  const done: ClaudeEvent[] = [{ type: 'done', sessionId: 's', text: 'hi' }];
  const collect = async (it: AsyncIterable<ClaudeEvent>) => { for await (const _ of it) void _; };

  it('files the lesson in the given book and remembers it; later starts default to it', async () => {
    const repo = createRepo(openDb(':memory:'));
    const svc = createLessonService({ repo, runner: createFakeRunner(() => done) });
    const bk = repo.createBook('Rust');
    const first = svc.startLesson('Ownership', bk.id);
    await collect(first.events);
    expect(first.lesson.bookId).toBe(bk.id);
    expect(repo.getSetting('last_book')).toBe(bk.id);
    const second = svc.startLesson('Borrowing');
    await collect(second.events);
    expect(second.lesson.bookId).toBe(bk.id);
    expect(second.lesson.positionInBook).toBe(1);
  });

  it('falls back to Journal when the last book is gone, and stores it', async () => {
    const repo = createRepo(openDb(':memory:'));
    const svc = createLessonService({ repo, runner: createFakeRunner(() => done) });
    const bk = repo.createBook('Rust');
    repo.setSetting('last_book', bk.id);
    repo.deleteBook(bk.id);
    const { lesson, events } = svc.startLesson('Topic');
    await collect(events);
    expect(lesson.bookId).toBe(repo.journal().id);
    expect(repo.getSetting('last_book')).toBe(repo.journal().id);
    expect(repo.lastBook().id).toBe(repo.journal().id);
  });

  it('an unknown book id is refused', () => {
    const repo = createRepo(openDb(':memory:'));
    const svc = createLessonService({ repo, runner: createFakeRunner(() => done) });
    expect(() => svc.startLesson('Topic', 'nope')).toThrow(/Book not found/);
    expect(repo.listLessons()).toEqual([]);
  });
});
