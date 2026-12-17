import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';

/** The schema as it shipped before versioning (v1). Existing databases have user_version 0. */
const V1_SCHEMA = `
CREATE TABLE lessons (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, outline TEXT NOT NULL DEFAULT '[]',
  current_step INTEGER NOT NULL DEFAULT 0, claude_session_id TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, sent_content TEXT,
  created_at INTEGER NOT NULL, UNIQUE (lesson_id, seq)
);
CREATE TABLE side_questions (
  id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  anchor TEXT NOT NULL, question TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open',
  status TEXT NOT NULL DEFAULT 'answering', claude_session_id TEXT, gist TEXT,
  delivery TEXT NOT NULL DEFAULT 'none', created_at INTEGER NOT NULL
);
CREATE TABLE side_turns (
  id TEXT PRIMARY KEY, side_question_id TEXT NOT NULL REFERENCES side_questions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, UNIQUE (side_question_id, seq)
);
`;

function v1File(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-db-'));
  const file = path.join(dir, 'lerna.db');
  const db = new Database(file);
  db.exec(V1_SCHEMA);
  db.prepare('INSERT INTO lessons VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('l1', 'Rust', '[{"title":"A","done":true},{"title":"B","done":false}]', 1, 's1', 1, 1);
  db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)').run('m1', 'l1', 1, 'teacher', 'hello', null, 1);
  db.close();
  return file;
}

describe('db migrations', () => {
  it('migrates a v1 database to the latest version', () => {
    const file = v1File();
    const db = openDb(file);
    expect(db.pragma('user_version', { simple: true })).toBe(10);
    const repo = createRepo(db);
    const l = repo.getLesson('l1')!;
    expect(l.outline.map(({ title, done }) => ({ title, done }))).toEqual([{ title: 'A', done: true }, { title: 'B', done: false }]);
    const ids = l.outline.map((s) => s.id);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(repo.listMessages('l1')[0].segments).toBeNull();
    const notes = db.prepare("SELECT name FROM pragma_table_info('notes')").all() as { name: string }[];
    expect(notes.map((c) => c.name)).toEqual(
      ['lesson_id', 'step_id', 'body', 'margins', 'status', 'based_on', 'generation', 'updated_at']);
    db.close();

    const again = openDb(file);
    expect(again.pragma('user_version', { simple: true })).toBe(10);
    expect(createRepo(again).getLesson('l1')!.outline.map((s) => s.id)).toEqual(ids);
    again.close();
  });

  it('creates a fresh database at the latest version', () => {
    const db = openDb(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(10);
    const repo = createRepo(db);
    const l = repo.createLesson('X');
    const m = repo.addMessage(l.id, 'teacher', 'abc', undefined, [{ stepId: 'a', start: 0, end: 3 }]);
    expect(m.segments).toEqual([{ stepId: 'a', start: 0, end: 3 }]);
    expect(repo.addMessage(l.id, 'user', 'hi').segments).toBeNull();
  });
});

describe('migration v5', () => {
  it('tags existing folders with the machine Claude runs on now', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-db-')), 'lerna.db');
    const db = openDb(file);
    const repo = createRepo(db);
    const l = repo.createLesson('X');
    repo.addFolder(l.id, '/srv/code');
    for (const [k, v] of [['claude_transport', 'ssh'], ['ssh_host', 'box'], ['install_id', 'i']]) repo.setSetting(k, v);
    db.exec('ALTER TABLE lesson_folders DROP COLUMN machine');
    db.pragma('user_version = 4');
    db.close();
    const again = openDb(file);
    expect(again.prepare('SELECT machine FROM lesson_folders').all()).toEqual([{ machine: 'ssh:box' }]);
    expect(createRepo(again).usableFolders(l.id)).toEqual([{ path: '/srv/code', writable: false }]);
    again.close();
  });
});

describe('migration v6', () => {
  it('migrates a v5 database to v6 keeping data', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-db-')), 'lerna.db');
    const db = openDb(file);
    const l = createRepo(db).createLesson('X');
    db.exec('DROP TABLE code_cells; DROP TABLE lesson_env; DROP TABLE lesson_packages');
    db.pragma('user_version = 5');
    db.close();
    const again = openDb(file);
    expect(again.pragma('user_version', { simple: true })).toBe(10);
    const repo = createRepo(again);
    expect(repo.getLesson(l.id)!.title).toBe('X');
    expect(repo.listCells(l.id)).toEqual([]);
    expect(repo.getEnv(l.id)).toBeNull();
    again.close();
  });
});

describe('migration v7', () => {
  it('migrates v6 to v7 keeping data', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-db-')), 'lerna.db');
    const db = openDb(file);
    const l = createRepo(db).createLesson('X');
    db.exec('DROP TABLE lesson_views');
    db.pragma('user_version = 6');
    db.close();
    const again = openDb(file);
    expect(again.pragma('user_version', { simple: true })).toBe(10);
    const repo = createRepo(again);
    expect(repo.getLesson(l.id)!.title).toBe('X');
    expect(repo.getView(l.id)).toBeNull();
    again.close();
  });
});

describe('migration v8', () => {
  it('migrates v7 to v8 keeping data', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-db-')), 'lerna.db');
    const db = openDb(file);
    const repo = createRepo(db);
    const l = repo.createLesson('X');
    const anchor = { messageId: 'm1', exact: 'e', prefix: 'p', suffix: 's' };
    const q = repo.createSideQuestion(l.id, anchor, 'why?');
    db.exec(`DROP TABLE lesson_papers; DROP TABLE papers;
      ALTER TABLE side_questions DROP COLUMN step_id; ALTER TABLE chapter_extras DROP COLUMN glance;
      ALTER TABLE lesson_views DROP COLUMN paper_page; ALTER TABLE lesson_views DROP COLUMN paper_offset;`);
    db.pragma('user_version = 7');
    db.close();
    const again = openDb(file);
    expect(again.pragma('user_version', { simple: true })).toBe(10);
    const cols = (t: string) => (again.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('papers').length).toBeGreaterThan(0);
    expect(cols('lesson_papers')).toEqual(['lesson_id', 'paper_id']);
    expect(cols('side_questions')).toContain('step_id');
    expect(cols('chapter_extras')).toContain('glance');
    expect(cols('lesson_views')).toEqual(expect.arrayContaining(['paper_page', 'paper_offset']));
    const r2 = createRepo(again);
    expect(r2.getLesson(l.id)!.title).toBe('X');
    const side = r2.listSideQuestions(l.id)[0];
    expect(side.id).toBe(q.id);
    expect(side.anchor).toEqual(anchor);
    expect(side.stepId).toBeNull();
    again.close();
  });
});
