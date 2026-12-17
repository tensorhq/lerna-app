import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { isCodeAnchor, type Repo } from '@/lib/types';

const repoRow = (over: Partial<Repo> = {}): Repo => ({
  id: 'o__r@0123456789ab', machine: 'local', owner: 'o', name: 'r', ref: null, sha: '0123456789abcdef', subpath: '',
  dir: '/tmp/clone', description: 'd', language: 'TypeScript', defaultBranch: 'main', sizeKb: 12, url: 'https://github.com/o/r',
  clonedAt: 5, ...over,
});
const setup = () => { const db = openDb(':memory:'); return { db, repo: createRepo(db) }; };

describe('repos repo', () => {
  it('round-trips a repo keyed by (id, machine)', () => {
    const { repo } = setup();
    repo.putRepo(repoRow());
    repo.putRepo(repoRow({ machine: 'ssh:box', dir: '/remote/clone' }));
    expect(repo.getRepo('o__r@0123456789ab', 'local')).toEqual(repoRow());
    expect(repo.getRepo('o__r@0123456789ab', 'ssh:box')!.dir).toBe('/remote/clone');
    expect(repo.getRepo('o__r@0123456789ab', 'ssh:other')).toBeNull();
    repo.putRepo(repoRow({ ref: 'dev', subpath: 'src' }));
    expect(repo.getRepo('o__r@0123456789ab', 'local')).toEqual(repoRow({ ref: 'dev', subpath: 'src' }));
  });

  it('lessonRepo is null for other lessons and flips available with the machine', () => {
    const { repo } = setup();
    const l = repo.createLesson('R');
    expect(repo.lessonRepo(l.id)).toBeNull();
    repo.putRepo(repoRow());
    repo.setLessonRepo(l.id, repoRow());
    expect(repo.lessonRepo(l.id)).toEqual({ ...repoRow(), available: true });
    repo.setSetting('claude_transport', 'ssh');
    repo.setSetting('ssh_host', 'box');
    repo.setSetting('install_id', 'abc');
    expect(repo.lessonRepo(l.id)!.available).toBe(false);
  });

  it('the clone folder is locked read-only and survives folder edits', () => {
    const { repo } = setup();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-clone-'));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-other-'));
    const l = repo.createLesson('R');
    repo.putRepo(repoRow({ dir }));
    repo.setLessonRepo(l.id, repoRow({ dir }));
    expect(repo.folderStatus(l.id)).toEqual([{ path: dir, writable: false, locked: true, unavailable: false }]);
    repo.replaceFolders(l.id, []);
    expect(repo.listFolders(l.id)).toEqual([{ path: dir, writable: false, locked: true }]);
    repo.replaceFolders(l.id, [{ path: dir, writable: true }, { path: other, writable: true }]);
    expect(repo.listFolders(l.id)).toEqual([{ path: dir, writable: false, locked: true }, { path: other, writable: true }]);
    repo.removeFolder(l.id, dir);
    repo.setWritable(l.id, dir, true);
    expect(repo.usableFolders(l.id)[0]).toEqual({ path: dir, writable: false, locked: true });
  });

  it('re-adds a missing locked folder from the lesson repo', () => {
    const { db, repo } = setup();
    const l = repo.createLesson('R');
    repo.putRepo(repoRow());
    repo.setLessonRepo(l.id, repoRow());
    db.prepare('DELETE FROM lesson_folders').run();
    repo.replaceFolders(l.id, []);
    expect(repo.listFolders(l.id)).toEqual([{ path: '/tmp/clone', writable: false, locked: true }]);
  });

  it('migrating a v8 database adds the tables and columns and keeps rows', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-db-'));
    const file = path.join(dir, 'lerna.db');
    const first = openDb(file);
    const r = createRepo(first);
    const l = r.createLesson('Old');
    r.addFolder(l.id, '/x');
    first.exec('DROP TABLE repos; DROP TABLE lesson_repos; ALTER TABLE lesson_folders DROP COLUMN locked; ALTER TABLE lesson_views DROP COLUMN repo_path; ALTER TABLE lesson_views DROP COLUMN repo_line;');
    first.pragma('user_version = 8');
    first.close();
    const db = openDb(file);
    const cols = (t: string) => (db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('lesson_folders')).toContain('locked');
    expect(cols('lesson_views')).toEqual(expect.arrayContaining(['repo_path', 'repo_line']));
    expect(cols('repos')).toContain('size_kb');
    expect(cols('lesson_repos')).toContain('repo_id');
    expect(createRepo(db).listFolders(l.id)).toEqual([{ path: '/x', writable: false }]);
    expect(new Database(file, { readonly: true }).pragma('user_version', { simple: true })).toBe(10);
  });

  it('isCodeAnchor tells code anchors from the others', () => {
    expect(isCodeAnchor({ kind: 'code', repoId: 'r', path: 'a', startLine: 1, endLine: 2, exact: 'e', prefix: '', suffix: '' })).toBe(true);
    expect(isCodeAnchor({ messageId: 'm', exact: 'e', prefix: '', suffix: '' })).toBe(false);
  });
});
