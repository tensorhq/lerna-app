import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import type { LessonFile, Paper } from '@/lib/types';

const setup = () => { const db = openDb(':memory:'); const repo = createRepo(db); return { db, repo, lesson: repo.createLesson('L') }; };
const file = (name: string, over: Partial<Omit<LessonFile, 'addedAt'>> = {}): Omit<LessonFile, 'addedAt'> =>
  ({ name, size: 10, kind: 'text', sha256: 'abc', sourcePath: null, machines: ['local'], ...over });

describe('migration v10', () => {
  it('adds the file tables and paper columns; old papers read as arxiv', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-db-')), 'lerna.db');
    const db = openDb(f);
    const repo = createRepo(db);
    const l = repo.createLesson('X');
    const p: Paper = { id: '1.1v1', arxivId: '1.1', version: 1, title: 'T', authors: ['A'], published: '2020', abstract: 'a',
      url: 'u', hasSource: false, pages: 1, fetchedAt: 1, origin: 'arxiv', fileName: null };
    repo.putPaper(p);
    db.exec(`DROP TABLE lesson_files; DROP TABLE lesson_file_notes;
      ALTER TABLE papers DROP COLUMN origin; ALTER TABLE papers DROP COLUMN file_name;
      ALTER TABLE lessons DROP COLUMN files_stale;`);
    db.pragma('user_version = 9');
    db.close();
    const again = openDb(f);
    expect(again.pragma('user_version', { simple: true })).toBe(10);
    const cols = (t: string) => (again.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('lesson_files')).toEqual(['lesson_id', 'name', 'size', 'kind', 'sha256', 'source_path', 'added_at', 'machines']);
    expect(cols('lesson_file_notes')).toEqual(['lesson_id', 'seq', 'action', 'name']);
    expect(cols('lessons')).toContain('files_stale');
    const r = createRepo(again);
    expect(r.getPaper('1.1v1')).toEqual(p);
    expect(r.takeFilesStale(l.id)).toBe(false);
    r.markFilesStale(l.id);
    expect(r.takeFilesStale(l.id)).toBe(true);
    expect(r.takeFilesStale(l.id)).toBe(false);
    expect(r.getLesson(l.id)!.title).toBe('X');
    again.close();
  });
});

describe('lesson files repo', () => {
  it('adds, lists by added_at, and stores machines as an array', () => {
    const { repo, lesson } = setup();
    const a = repo.addLessonFile(lesson.id, file('a.txt', { sourcePath: '/x/a.txt', machines: ['local', 'box'] }));
    expect(a.addedAt).toBeGreaterThan(0);
    expect(a).toMatchObject({ name: 'a.txt', size: 10, kind: 'text', sha256: 'abc', sourcePath: '/x/a.txt', machines: ['local', 'box'] });
    repo.addLessonFile(lesson.id, file('b.png', { kind: 'image' }));
    const list = repo.listLessonFiles(lesson.id);
    expect(list.map((f) => f.name)).toEqual(['a.txt', 'b.png']);
    expect(list[0]).toEqual(a);
    expect(repo.listLessonFiles('nope')).toEqual([]);
  });

  it('refuses a second file with a taken name', () => {
    const { repo, lesson } = setup();
    repo.addLessonFile(lesson.id, file('a.txt'));
    expect(() => repo.addLessonFile(lesson.id, file('a.txt'))).toThrow();
    expect(repo.listLessonFiles(lesson.id)).toHaveLength(1);
    expect(repo.fileNotes(lesson.id)).toHaveLength(1);
  });

  it('records an added note, and markFileOn adds a machine once', () => {
    const { repo, lesson } = setup();
    repo.addLessonFile(lesson.id, file('a.txt'));
    expect(repo.fileNotes(lesson.id)).toEqual([{ seq: expect.any(Number), action: 'added', name: 'a.txt' }]);
    repo.markFileOn(lesson.id, 'a.txt', 'box');
    repo.markFileOn(lesson.id, 'a.txt', 'box');
    expect(repo.listLessonFiles(lesson.id)[0].machines).toEqual(['local', 'box']);
  });

  it('removing before the note was sent drops the added note', () => {
    const { repo, lesson } = setup();
    repo.addLessonFile(lesson.id, file('a.txt'));
    expect(repo.removeLessonFile(lesson.id, 'a.txt')).toBe(true);
    expect(repo.listLessonFiles(lesson.id)).toEqual([]);
    expect(repo.fileNotes(lesson.id)).toEqual([]);
    expect(repo.removeLessonFile(lesson.id, 'a.txt')).toBe(false);
  });

  it('removing after the notes were cleared appends a removed note', () => {
    const { repo, lesson } = setup();
    repo.addLessonFile(lesson.id, file('a.txt'));
    const [n] = repo.fileNotes(lesson.id);
    repo.clearFileNotes(lesson.id, n.seq);
    expect(repo.fileNotes(lesson.id)).toEqual([]);
    expect(repo.removeLessonFile(lesson.id, 'a.txt')).toBe(true);
    expect(repo.fileNotes(lesson.id)).toEqual([{ seq: expect.any(Number), action: 'removed', name: 'a.txt' }]);
  });

  it('clearFileNotes only clears up to the given seq', () => {
    const { repo, lesson } = setup();
    repo.addLessonFile(lesson.id, file('a.txt'));
    const [first] = repo.fileNotes(lesson.id);
    repo.addLessonFile(lesson.id, file('b.txt'));
    repo.clearFileNotes(lesson.id, first.seq);
    expect(repo.fileNotes(lesson.id).map((n) => n.name)).toEqual(['b.txt']);
  });

  it('deleting a lesson cascades to files and notes', () => {
    const { db, repo, lesson } = setup();
    repo.addLessonFile(lesson.id, file('a.txt'));
    db.prepare('DELETE FROM lessons WHERE id = ?').run(lesson.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM lesson_files').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM lesson_file_notes').get()).toEqual({ n: 0 });
  });

  it('round-trips a file paper', () => {
    const { repo } = setup();
    const p: Paper = { id: 'f1', arxivId: '', version: 0, title: 'Mine', authors: [], published: '', abstract: '',
      url: '', hasSource: false, pages: 3, fetchedAt: 5, origin: 'file', fileName: 'mine.pdf' };
    repo.putPaper(p);
    expect(repo.getPaper('f1')).toEqual(p);
  });
});
