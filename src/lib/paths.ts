import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * One-time move from the app's old name (Margin): ~/.margin → ~/.lerna, margin.db → lerna.db.
 * Only runs when the new home doesn't exist yet, so it never overwrites anything.
 */
export function migrateLegacyHome(home: string, legacy: string): void {
  if (fs.existsSync(home) || !fs.existsSync(legacy)) return;
  fs.renameSync(legacy, home);
  for (const suffix of ['', '-wal', '-shm']) {
    const from = path.join(home, `margin.db${suffix}`);
    if (fs.existsSync(from)) fs.renameSync(from, path.join(home, `lerna.db${suffix}`));
  }
}

export function lernaHome(): string {
  if (process.env.LERNA_HOME) return process.env.LERNA_HOME;
  const home = path.join(os.homedir(), '.lerna');
  migrateLegacyHome(home, path.join(os.homedir(), '.margin'));
  return home;
}

export function workspaceDir(): string {
  const dir = path.join(lernaHome(), 'workspace');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function dbPath(): string {
  return path.join(lernaHome(), 'lerna.db');
}
