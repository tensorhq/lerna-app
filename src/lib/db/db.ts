import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { dbPath } from '../paths';
import { newStepId } from '../teacher/outline';

/** v1: the schema as first shipped (databases from then have user_version 0 and these tables). */
const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS lessons (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  outline TEXT NOT NULL DEFAULT '[]',
  current_step INTEGER NOT NULL DEFAULT 0,
  claude_session_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  sent_content TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (lesson_id, seq)
);
CREATE TABLE IF NOT EXISTS side_questions (
  id TEXT PRIMARY KEY,
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  anchor TEXT NOT NULL,
  question TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  status TEXT NOT NULL DEFAULT 'answering',
  claude_session_id TEXT,
  gist TEXT,
  delivery TEXT NOT NULL DEFAULT 'none',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS side_turns (
  id TEXT PRIMARY KEY,
  side_question_id TEXT NOT NULL REFERENCES side_questions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  UNIQUE (side_question_id, seq)
);
`;

export type Db = Database.Database;

/** v2: reply segments, per-step notes, and stable ids on every outline step. */
function migrateV2(db: Db) {
  db.exec(`
ALTER TABLE messages ADD COLUMN segments TEXT;
CREATE TABLE IF NOT EXISTS notes (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  body TEXT,
  margins TEXT NOT NULL DEFAULT '{}',
  status TEXT,
  based_on TEXT,
  generation INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER,
  PRIMARY KEY (lesson_id, step_id)
);
`);
  const rows = db.prepare('SELECT id, outline FROM lessons').all() as { id: string; outline: string }[];
  const update = db.prepare('UPDATE lessons SET outline = ? WHERE id = ?');
  for (const r of rows) {
    let steps: unknown;
    try { steps = JSON.parse(r.outline); } catch { continue; }
    if (!Array.isArray(steps)) continue;
    const seen = new Set<string>();
    const withIds = steps.map((s) => {
      let id = s && typeof s.id === 'string' && s.id && !seen.has(s.id) ? s.id as string : newStepId();
      while (seen.has(id)) id = newStepId();
      seen.add(id);
      return { ...s, id };
    });
    update.run(JSON.stringify(withIds), r.id);
  }
}

/**
 * v3: books (every lesson is a chapter of one book), a small settings table, and chapter extras.
 * Creates the Journal book and files every existing lesson in it, in creation order.
 */
function migrateV3(db: Db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  is_journal INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE lessons ADD COLUMN book_id TEXT REFERENCES books(id);
ALTER TABLE lessons ADD COLUMN position_in_book INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS lessons_book ON lessons (book_id, position_in_book);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS chapter_extras (
  lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  key_ideas TEXT,
  review TEXT,
  based_on TEXT,
  generation INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);
`);
  const journal = crypto.randomUUID();
  db.prepare("INSERT INTO books (id, title, position, created_at, is_journal) VALUES (?, 'Journal', 0, ?, 1)")
    .run(journal, Date.now());
  const ids = db.prepare('SELECT id FROM lessons ORDER BY created_at, rowid').all() as { id: string }[];
  const file = db.prepare('UPDATE lessons SET book_id = ?, position_in_book = ? WHERE id = ?');
  ids.forEach((r, i) => file.run(journal, i, r.id));
}

/**
 * v4: code folders attached to a lesson (Claude may read them; `writable` lets it edit there too), and
 * the files a teacher reply or side answer changed (JSON array of paths).
 */
function migrateV4(db: Db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS lesson_folders (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  writable INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (lesson_id, path)
);
ALTER TABLE messages ADD COLUMN changed_files TEXT;
ALTER TABLE side_turns ADD COLUMN changed_files TEXT;
`);
}

/**
 * v5: the machine a code folder was checked on (`local` or `ssh:<host>`), so that after switching where
 * Claude runs, folders from the other machine are not passed (see repo.usableFolders). Existing folders
 * get the machine Claude runs on now: that is where they were last checked.
 */
function migrateV5(db: Db) {
  db.exec(`ALTER TABLE lesson_folders ADD COLUMN machine TEXT;`);
  const get = (k: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string | null } | undefined)?.value ?? null;
  db.prepare('UPDATE lesson_folders SET machine = ?').run(machineOf(get));
}

/**
 * Which machine Claude runs on, as stored with folders: `local` or `ssh:<host>`. Mirrors claudeConfig
 * (SSH only with a host and an install id).
 */
export function machineOf(getSetting: (key: string) => string | null): string {
  const host = getSetting('ssh_host');
  return getSetting('claude_transport') === 'ssh' && host && getSetting('install_id') ? `ssh:${host}` : 'local';
}

function migrateV8(db: Db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS papers (id TEXT PRIMARY KEY, arxiv_id TEXT NOT NULL, version INTEGER NOT NULL,
  title TEXT NOT NULL, authors TEXT NOT NULL, published TEXT NOT NULL, abstract TEXT NOT NULL, url TEXT NOT NULL,
  has_source INTEGER NOT NULL, pages INTEGER NOT NULL, fetched_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS papers_arxiv ON papers (arxiv_id, version);
CREATE TABLE IF NOT EXISTS lesson_papers (lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  paper_id TEXT NOT NULL REFERENCES papers(id));`);
  // ALTER ... ADD COLUMN has no IF NOT EXISTS: skip columns already there (older tests rewind user_version on a current schema).
  const addColumn = (table: string, column: string, ddl: string) => {
    const has = (db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column));
    if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  addColumn('side_questions', 'step_id', 'TEXT');
  addColumn('chapter_extras', 'glance', 'TEXT');
  addColumn('lesson_views', 'paper_page', 'INTEGER');
  addColumn('lesson_views', 'paper_offset', 'REAL NOT NULL DEFAULT 0');
}

function migrateV9(db: Db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS repos (id TEXT NOT NULL, machine TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL,
  ref TEXT, sha TEXT NOT NULL, subpath TEXT NOT NULL DEFAULT '', dir TEXT NOT NULL, description TEXT, language TEXT,
  default_branch TEXT, size_kb INTEGER, url TEXT NOT NULL, cloned_at INTEGER NOT NULL, PRIMARY KEY (id, machine));
CREATE TABLE IF NOT EXISTS lesson_repos (lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  repo_id TEXT NOT NULL, machine TEXT NOT NULL, subpath TEXT NOT NULL DEFAULT '', ref TEXT);`);
  const addColumn = (table: string, column: string, ddl: string) => {
    const has = (db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column));
    if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  addColumn('lesson_repos', 'subpath', "TEXT NOT NULL DEFAULT ''");
  addColumn('lesson_repos', 'ref', 'TEXT');
  addColumn('lesson_folders', 'locked', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('lesson_views', 'repo_path', 'TEXT');
  addColumn('lesson_views', 'repo_line', 'INTEGER');
}

function migrateV10(db: Db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS lesson_files (lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  name TEXT NOT NULL, size INTEGER NOT NULL, kind TEXT NOT NULL, sha256 TEXT NOT NULL, source_path TEXT,
  added_at INTEGER NOT NULL, machines TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (lesson_id, name));
CREATE TABLE IF NOT EXISTS lesson_file_notes (lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  seq INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, name TEXT NOT NULL);`);
  const addColumn = (table: string, column: string, ddl: string) => {
    const has = (db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column));
    if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  addColumn('papers', 'origin', "TEXT NOT NULL DEFAULT 'arxiv'");
  addColumn('papers', 'file_name', 'TEXT');
  // Set when the lesson's files folder appears or goes away; the next run drops the Claude sessions.
  addColumn('lessons', 'files_stale', 'INTEGER NOT NULL DEFAULT 0');
}

function migrateV7(db: Db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS lesson_views (
  lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  message_id TEXT, pos_offset REAL NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'lesson',
  seen_message_id TEXT, updated_at INTEGER NOT NULL
);`);
}

function migrateV6(db: Db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS code_cells (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                -- 'lesson' | 'side'
  message_id TEXT NOT NULL,          -- messages.id or side_turns.id
  block_index INTEGER NOT NULL,
  original_hash TEXT NOT NULL,
  edited_code TEXT,
  last_code TEXT,
  output TEXT,                       -- JSON RunOutput[]
  status TEXT,
  duration_ms INTEGER,
  installs TEXT,                     -- JSON Install[]
  ran_at INTEGER,
  reported INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (message_id, block_index)
);
CREATE INDEX IF NOT EXISTS code_cells_lesson ON code_cells (lesson_id);
CREATE TABLE IF NOT EXISTS lesson_env (
  lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  machine TEXT NOT NULL, dir TEXT NOT NULL, cwd TEXT NOT NULL, kind TEXT NOT NULL,
  linked INTEGER NOT NULL DEFAULT 0,          -- a project folder is linked editable
  created_at INTEGER NOT NULL
);
-- Files Lerna created in user folders; survives switching environments back and forth.
CREATE TABLE IF NOT EXISTS lesson_created_files (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  machine TEXT NOT NULL, path TEXT NOT NULL,
  PRIMARY KEY (lesson_id, machine, path)
);
CREATE TABLE IF NOT EXISTS lesson_packages (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  env_dir TEXT NOT NULL, pkg TEXT NOT NULL, version TEXT,
  auto INTEGER NOT NULL DEFAULT 1, reason TEXT, added_at INTEGER NOT NULL,
  PRIMARY KEY (lesson_id, env_dir, pkg)
);`);
}

/** Index i upgrades a database from user_version i to i + 1. */
const MIGRATIONS: ((db: Db) => void)[] = [
  (db) => db.exec(SCHEMA_V1),
  migrateV2,
  migrateV3,
  migrateV4,
  migrateV5,
  migrateV6,
  migrateV7,
  migrateV8,
  migrateV9,
  migrateV10,
];

function migrate(db: Db) {
  const version = () => db.pragma('user_version', { simple: true }) as number;
  for (let v = version(); v < MIGRATIONS.length; v++) {
    // Immediate: take the write lock first, then re-read the version, so a second process opening
    // the same file at the same moment skips steps the first already applied.
    db.transaction(() => {
      if (version() !== v) return;
      MIGRATIONS[v](db);
      db.pragma(`user_version = ${v + 1}`);
    }).immediate();
  }
}

export function openDb(file: string = dbPath()): Db {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}
