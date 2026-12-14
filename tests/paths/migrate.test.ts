import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateLegacyHome } from '@/lib/paths';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-paths-')); }

describe('migrateLegacyHome', () => {
  it('moves ~/.margin to ~/.lerna and renames the database files', () => {
    const root = tmp();
    const legacy = path.join(root, '.margin');
    const home = path.join(root, '.lerna');
    fs.mkdirSync(path.join(legacy, 'workspace'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'margin.db'), 'db');
    fs.writeFileSync(path.join(legacy, 'margin.db-wal'), 'wal');
    migrateLegacyHome(home, legacy);
    expect(fs.existsSync(legacy)).toBe(false);
    expect(fs.readFileSync(path.join(home, 'lerna.db'), 'utf8')).toBe('db');
    expect(fs.readFileSync(path.join(home, 'lerna.db-wal'), 'utf8')).toBe('wal');
    expect(fs.existsSync(path.join(home, 'workspace'))).toBe(true);
  });

  it('never touches an existing new home', () => {
    const root = tmp();
    const legacy = path.join(root, '.margin');
    const home = path.join(root, '.lerna');
    fs.mkdirSync(legacy); fs.writeFileSync(path.join(legacy, 'margin.db'), 'old');
    fs.mkdirSync(home); fs.writeFileSync(path.join(home, 'lerna.db'), 'new');
    migrateLegacyHome(home, legacy);
    expect(fs.readFileSync(path.join(home, 'lerna.db'), 'utf8')).toBe('new');
    expect(fs.existsSync(path.join(legacy, 'margin.db'))).toBe(true);
  });

  it('does nothing when there is no old data', () => {
    const root = tmp();
    migrateLegacyHome(path.join(root, '.lerna'), path.join(root, '.margin'));
    expect(fs.existsSync(path.join(root, '.lerna'))).toBe(false);
  });
});
