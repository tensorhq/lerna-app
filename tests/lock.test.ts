import { describe, it, expect, beforeEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireLock, lockFileShown } from '@/lib/lock';

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-lock-')); });
const file = () => path.join(home, 'server.lock');
/** A pid that is certainly dead: a child that has already exited. */
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!;

describe('acquireLock', () => {
  it('writes server.lock with the pid and port', () => {
    const l = acquireLock(home, process.pid, 3000);
    expect(l.ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ pid: process.pid, port: 3000 });
  });

  it('a second acquire fails while the holder is alive', () => {
    // The parent process (vitest's runner) is alive and is not us.
    expect(acquireLock(home, process.ppid, 4000).ok).toBe(true);
    const l = acquireLock(home, process.pid, 5000);
    expect(l).toEqual({ ok: false, holder: { pid: process.ppid, port: 4000 } });
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).pid).toBe(process.ppid);
  });

  it('a stale pid is taken over', () => {
    fs.writeFileSync(file(), JSON.stringify({ pid: deadPid(), port: 4000 }));
    const l = acquireLock(home, process.pid, 5000);
    expect(l.ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ pid: process.pid, port: 5000 });
  });

  it('a garbled lock file is taken over', () => {
    fs.writeFileSync(file(), 'not json');
    expect(acquireLock(home, process.pid, 5000).ok).toBe(true);
  });

  it('a lock held by the current pid counts as ours (dev HMR rebuilds the server)', () => {
    expect(acquireLock(home, process.pid, 3000).ok).toBe(true);
    expect(acquireLock(home, process.pid, 3000).ok).toBe(true);
  });

  it('release removes the file', () => {
    const l = acquireLock(home, process.pid, 3000);
    if (!l.ok) throw new Error('expected the lock');
    l.release();
    expect(fs.existsSync(file())).toBe(false);
  });

  it('release leaves a lock that another process has since taken', () => {
    const l = acquireLock(home, process.pid, 3000);
    if (!l.ok) throw new Error('expected the lock');
    fs.writeFileSync(file(), JSON.stringify({ pid: process.ppid, port: 4000 }));
    l.release();
    expect(fs.existsSync(file())).toBe(true);
  });

  it('creates the home directory if needed', () => {
    const nested = path.join(home, 'a', 'b');
    expect(acquireLock(nested, process.pid, 1).ok).toBe(true);
    expect(fs.existsSync(path.join(nested, 'server.lock'))).toBe(true);
  });
});

describe('acquireLock I/O errors', () => {
  it('reports an unwritable home instead of throwing', () => {
    if (process.getuid?.() === 0) return; // root ignores permissions
    fs.chmodSync(home, 0o500);
    try {
      const l = acquireLock(home, process.pid, 3000);
      expect(l.ok).toBe(false);
      if (l.ok || !('error' in l)) throw new Error('expected an I/O error');
      expect(l.error).toMatch(/^Lerna can't write to .+: .*EACCES/);
    } finally {
      fs.chmodSync(home, 0o700);
    }
  });

  it('reports a home that cannot be created', () => {
    const file = path.join(home, 'a-file');
    fs.writeFileSync(file, '');
    const l = acquireLock(path.join(file, 'sub'), process.pid, 3000);
    expect(l.ok).toBe(false);
    if (l.ok || !('error' in l)) throw new Error('expected an I/O error');
    expect(l.error).toMatch(/^Lerna can't write to .+: .*(ENOTDIR|EEXIST)/);
  });
});

describe('lockFileShown', () => {
  it('names server.lock in the Lerna folder, with ~ for the home folder', () => {
    expect(lockFileShown(path.join(os.homedir(), '.lerna'))).toBe('~/.lerna/server.lock');
    expect(lockFileShown('/srv/lerna')).toBe('/srv/lerna/server.lock');
  });
});
