import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import { createEnvManager, resolveEnv, UvMissingError } from '@/lib/run/env';
import type { EnvPath, RunMachine } from '@/lib/run/machine';

// A fake uv: a node script that logs its args, and creates .venv / pyproject.toml / uv.lock.
const FAKE = `
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
const log = (s) => fs.appendFileSync(process.env.FAKE_LOG, s + '\\n');
const exit = Number(process.env.FAKE_EXIT || 0);
if (exit) process.exit(exit);
const sleep = Number(process.env.FAKE_SLEEP || 0);
log('start ' + a.join(' ') + ' ' + Date.now());
setTimeout(() => {
  if (a[0] === 'init') { if (!fs.existsSync('pyproject.toml')) fs.writeFileSync('pyproject.toml', ''); }
  else if (a[0] === 'venv') fs.mkdirSync('.venv', { recursive: true });
  else if (a[0] === 'add') {
    if (a.slice(1).some((x) => /^bad/.test(require('path').basename(x))) && a.length > 2) { console.error('boom a\\nboom b\\nboom c\\nboom d'); log('end ' + Date.now()); process.exit(1); }
    if (a.slice(1).some((x) => /^bad/.test(require('path').basename(x)))) { console.error('no such package'); log('end ' + Date.now()); process.exit(1); }
    fs.writeFileSync('uv.lock', '');
  } else if (a[0] === 'pip') {
    console.log(JSON.stringify([{ name: 'Scikit_Learn', version: '1.5.0' }, { name: 'numpy', version: '2.0.1' }, { name: 'demo-pkg', version: '0.1' }]));
  }
  log('end ' + Date.now());
}, sleep);
if (a[0] === 'add' && process.env.FAKE_HANG) setInterval(() => {}, 1000);
`;

let tmp: string;
let repo: Repo;
let log: string;
const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
const calls = () => lines().filter((l) => l.startsWith('start ')).map((l) => l.split(' ').slice(1, -1).join(' '));

function fakeMachine(key = 'local', env: Record<string, string> = {}): RunMachine {
  const dirOf = (p: EnvPath) => ('abs' in p ? p.abs : path.join(tmp, 'lessons', p.lesson));
  const script = path.join(tmp, 'fake-uv.js');
  fs.writeFileSync(script, FAKE);
  return {
    key, kind: 'local',
    async prepare() {},
    uv(dir, args) {
      if ('lesson' in dir) fs.mkdirSync(dirOf(dir), { recursive: true });
      return spawn(process.execPath, [script, ...args], { cwd: dirOf(dir), env: { ...process.env, FAKE_LOG: log, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    },
    runner() { throw new Error('unused'); },
    show: (p) => ('abs' in p ? p.abs : `~/lessons/${p.lesson}`),
    async exists(dir, file) { return fs.existsSync(path.join(dirOf(dir), file)); },
    async remove(dir, names) { for (const n of names) fs.rmSync(path.join(dirOf(dir), n), { recursive: true, force: true }); },
  };
}

let lessonId: string;
let folder: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-env-'));
  log = path.join(tmp, 'log.txt');
  folder = path.join(tmp, 'proj');
  fs.mkdirSync(folder);
  repo = createRepo(openDb(':memory:'));
  lessonId = repo.createLesson('t').id;
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
const mgr = (m = fakeMachine(), extra: { capMs?: number; killGraceMs?: number } = {}) => createEnvManager({ repo, machine: () => m, ...extra });

describe('resolveEnv', () => {
  const no = async () => false;
  it('no folders → managed lesson dir, cwd the same', async () => {
    expect(await resolveEnv('l1', [], 'local', no)).toEqual({ machine: 'local', dir: { lesson: 'l1' }, cwd: { lesson: 'l1' }, kind: 'managed' });
  });
  it('an editable folder without pyproject → folder kind, the env there', async () => {
    expect(await resolveEnv('l1', [{ path: '/a', writable: true }], 'local', no))
      .toEqual({ machine: 'local', dir: { abs: '/a' }, cwd: { abs: '/a' }, kind: 'folder' });
  });
  it('an editable project folder → managed env, project linked, cwd the folder', async () => {
    expect(await resolveEnv('l1', [{ path: '/a', writable: true }], 'local', async () => true))
      .toEqual({ machine: 'local', dir: { lesson: 'l1' }, cwd: { abs: '/a' }, kind: 'project', project: '/a' });
  });
  it('read-only folders are ignored', async () => {
    const r = await resolveEnv('l1', [{ path: '/ro', writable: false }, { path: '/rw', writable: true }], 'local', no);
    expect(r.cwd).toEqual({ abs: '/rw' });
    expect((await resolveEnv('l1', [{ path: '/ro', writable: false }], 'local', async () => true)).kind).toBe('managed');
  });
});

describe('env manager', () => {
  it('resolveEnv follows the machine', async () => {
    repo.addFolder(lessonId, folder, true);
    const m = mgr();
    await m.ensure(lessonId);
    await m.install(lessonId, [{ pkg: 'numpy', reason: 'import' }]);
    expect(m.info(lessonId)!.packages.map((p) => p.pkg)).toEqual(['numpy']);
    // switch to an ssh machine: the folder was checked on local, so it is not usable there
    repo.setSetting('claude_transport', 'ssh');
    repo.setSetting('ssh_host', 'h');
    repo.setSetting('install_id', 'i1');
    const ssh = mgr(fakeMachine('ssh:h'));
    expect(ssh.info(lessonId)).toBeNull();
    const env = await ssh.ensure(lessonId);
    expect(env.kind).toBe('managed');
    expect(repo.getEnv(lessonId)).toMatchObject({ machine: 'ssh:h', dir: `lessons/${lessonId}`, kind: 'managed', linked: false });
    const info = ssh.info(lessonId)!;
    expect(info.machine).toBe('ssh:h');
    expect(info.dir).toBe(`~/lessons/${lessonId}`);
    expect(info.packages).toEqual([]);
  });

  it('ensure runs uv init and uv venv once, and records created files in a user folder', async () => {
    repo.addFolder(lessonId, folder, true);
    fs.writeFileSync(path.join(folder, 'mine.py'), 'x');
    const m = mgr();
    const env = await m.ensure(lessonId);
    expect(env.kind).toBe('folder');
    await m.ensure(lessonId);
    expect(calls()).toEqual(['init --bare --no-workspace', 'venv']);
    expect(repo.getEnv(lessonId)).toMatchObject({ dir: folder, cwd: folder, kind: 'folder' });
    expect(repo.createdFiles(lessonId, 'local', folder).sort()).toEqual(['.venv', 'pyproject.toml']);
    await m.install(lessonId, [{ pkg: 'numpy', reason: 'import' }]);
    expect(repo.createdFiles(lessonId, 'local', folder).sort()).toEqual(['.venv', 'pyproject.toml', 'uv.lock']);
    expect((await m.ensure(lessonId)).kind).toBe('folder'); // our own pyproject does not make it a project
  });

  it('ensure links the project once with uv add --editable', async () => {
    fs.writeFileSync(path.join(folder, 'pyproject.toml'), '[project]\nname="proj"\n');
    repo.addFolder(lessonId, folder, true);
    const m = mgr();
    const env = await m.ensure(lessonId);
    expect(env).toMatchObject({ kind: 'project', project: folder });
    await m.ensure(lessonId);
    expect(calls()).toEqual(['init --bare --no-workspace', 'venv', `add --editable ${folder}`]);
    expect(fs.readFileSync(path.join(folder, 'pyproject.toml'), 'utf8')).toContain('name="proj"');
    expect(fs.existsSync(path.join(folder, '.venv'))).toBe(false);
    expect(repo.getEnv(lessonId)).toMatchObject({ dir: `lessons/${lessonId}`, cwd: folder, kind: 'project' });
    expect(repo.getEnv(lessonId)!.linked).toBe(true);
    expect(m.info(lessonId)!.packages).toEqual([]);
  });

  it('a failing project link does not fail ensure', async () => {
    fs.writeFileSync(path.join(folder, 'pyproject.toml'), '');
    repo.addFolder(lessonId, folder, true);
    const m = mgr(fakeMachine('local', {}));
    // make "add --editable <folder>" fail: folder name starts with "bad"
    const bad = path.join(tmp, 'badproj');
    fs.mkdirSync(bad);
    fs.writeFileSync(path.join(bad, 'pyproject.toml'), '');
    repo.removeFolder(lessonId, folder);
    repo.addFolder(lessonId, bad, true);
    await expect(m.ensure(lessonId)).resolves.toMatchObject({ kind: 'project' });
    expect(m.info(lessonId)!.packages).toEqual([]);
    expect(repo.getEnv(lessonId)!.linked).toBe(false);
  });

  it('install refuses invalid names without running uv', async () => {
    const m = mgr();
    const r = await m.install(lessonId, [{ pkg: '-e evil', reason: 'import' }, { pkg: 'a;b', reason: 'error' }]);
    expect(r.map((x) => x.ok)).toEqual([false, false]);
    expect(calls()).toEqual([]);
  });

  it('install serializes per env', async () => {
    const m = mgr(fakeMachine('local', { FAKE_SLEEP: '150' }));
    await m.ensure(lessonId);
    fs.writeFileSync(log, '');
    const a = m.install(lessonId, [{ pkg: 'one', reason: 'import' }]);
    const b = m.install(lessonId, [{ pkg: 'two', reason: 'import' }]);
    expect(m.preparing(lessonId).sort()).toEqual(['one', 'two']);
    await Promise.all([a, b]);
    expect(m.preparing(lessonId)).toEqual([]);
    // uv's own start/end lines must not interleave: start, end, start, end
    const seq = lines().map((l) => l.split(' ')[0]);
    expect(seq.length).toBeGreaterThanOrEqual(4);
    seq.forEach((w, k) => expect(w).toBe(k % 2 === 0 ? 'start' : 'end'));
  });

  it('install retries one by one after a combined failure', async () => {
    const m = mgr();
    const r = await m.install(lessonId, [{ pkg: 'numpy', reason: 'import' }, { pkg: 'badone', reason: 'error' }, { pkg: 'demo-pkg', reason: 'prelude' }]);
    expect(r).toEqual([
      { pkg: 'numpy', ok: true, version: '2.0.1' },
      { pkg: 'badone', ok: false, version: null, message: 'no such package' },
      { pkg: 'demo-pkg', ok: true, version: '0.1' },
    ]);
    expect(calls().filter((c) => c.startsWith('add'))).toEqual(['add numpy badone demo-pkg', 'add numpy', 'add badone', 'add demo-pkg']);
  });

  it('install failure message is the last 3 stderr lines', async () => {
    const m = mgr();
    // single package "bad" fails with one line; combined run printed 4 lines, which are not reported
    const r = await m.install(lessonId, [{ pkg: 'bad1', reason: 'import' }]);
    expect(r[0].message).toBe('no such package');
  });

  it('install stores versions and reasons', async () => {
    const m = mgr();
    await m.install(lessonId, [{ pkg: 'scikit-learn', reason: 'import' }, { pkg: 'numpy', reason: 'prelude' }]);
    const pk = m.info(lessonId)!.packages;
    expect(pk.map((p) => [p.pkg, p.version, p.reason, p.auto]).sort()).toEqual([
      ['numpy', '2.0.1', 'prelude', true], ['scikit-learn', '1.5.0', 'import', true],
    ]);
  });

  it('the 30 minute cap kills uv and fails every package', async () => {
    const m = mgr(fakeMachine('local', { FAKE_SLEEP: '60000', FAKE_HANG: '1' }), { capMs: 300, killGraceMs: 100 });
    await m.ensure(lessonId).catch(() => {});
    const m2 = mgr(fakeMachine('local', {}), { capMs: 300, killGraceMs: 100 });
    await m2.ensure(lessonId);
    const slow = mgr(fakeMachine('local', { FAKE_SLEEP: '60000', FAKE_HANG: '1' }), { capMs: 300, killGraceMs: 100 });
    const r = await slow.install(lessonId, [{ pkg: 'a', reason: 'import' }, { pkg: 'b', reason: 'import' }]);
    expect(r.map((x) => x.message)).toEqual(['Installing took longer than 30 minutes', 'Installing took longer than 30 minutes']);
  });

  it('an aborted install kills uv', async () => {
    const m = mgr(fakeMachine('local', { FAKE_SLEEP: '60000', FAKE_HANG: '1' }), { killGraceMs: 100 });
    await mgr().ensure(lessonId);
    const ac = new AbortController();
    const p = m.install(lessonId, [{ pkg: 'a', reason: 'import' }], ac.signal);
    await new Promise((r) => setTimeout(r, 400));
    ac.abort();
    const r = await p;
    expect(r[0]).toMatchObject({ ok: false, message: 'Stopped' });
  });

  it('reset deletes .venv and created files only, then forgets the env', async () => {
    repo.addFolder(lessonId, folder, true);
    fs.writeFileSync(path.join(folder, 'mine.py'), 'x');
    const m = mgr();
    await m.ensure(lessonId);
    await m.install(lessonId, [{ pkg: 'numpy', reason: 'import' }]);
    await m.reset(lessonId);
    expect(fs.readdirSync(folder)).toEqual(['mine.py']);
    expect(repo.getEnv(lessonId)).toBeNull();
    expect(repo.listPackages(lessonId, folder)).toEqual([]);
    expect(m.info(lessonId)).toBeNull();
  });

  it('a folder env survives switching away and back, and reset removes what Lerna made', async () => {
    repo.addFolder(lessonId, folder, true);
    const m = mgr();
    await m.ensure(lessonId);
    await m.install(lessonId, [{ pkg: 'numpy', reason: 'import' }]);
    // switch to ssh (folder unusable there) and back
    repo.setSetting('claude_transport', 'ssh'); repo.setSetting('ssh_host', 'h'); repo.setSetting('install_id', 'i1');
    expect((await mgr(fakeMachine('ssh:h')).ensure(lessonId)).kind).toBe('managed');
    repo.setSetting('claude_transport', 'local');
    expect((await m.ensure(lessonId)).kind).toBe('folder');
    await m.reset(lessonId);
    expect(fs.readdirSync(folder)).toEqual([]);
    expect(repo.createdFiles(lessonId, 'local', folder)).toEqual([]);
  });

  it('reset leaves a .venv the user already had', async () => {
    fs.mkdirSync(path.join(folder, '.venv'));
    repo.addFolder(lessonId, folder, true);
    const m = mgr();
    await m.ensure(lessonId);
    await m.reset(lessonId);
    expect(fs.readdirSync(folder)).toEqual(['.venv']);
  });

  it('a deleted editable folder reports Folder not found, not a missing uv', async () => {
    fs.rmSync(folder, { recursive: true });
    repo.usableFolders = () => [{ path: folder, writable: true }]; // deleted after the folder list was read
    const e = await mgr().ensure(lessonId).catch((x) => x);
    expect(e).not.toBeInstanceOf(UvMissingError);
    expect(e.message).toBe(`Folder not found: ${folder}`);
  });

  it('a failing single package runs uv add once', async () => {
    const m = mgr();
    await m.ensure(lessonId);
    await m.install(lessonId, [{ pkg: 'bad1', reason: 'import' }]);
    expect(calls().filter((c) => c.startsWith('add'))).toEqual(['add bad1']);
  });

  it('reset of a project env spares the user folder', async () => {
    fs.writeFileSync(path.join(folder, 'pyproject.toml'), 'keep');
    repo.addFolder(lessonId, folder, true);
    const m = mgr();
    await m.ensure(lessonId);
    await m.reset(lessonId);
    expect(fs.readFileSync(path.join(folder, 'pyproject.toml'), 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(tmp, 'lessons', lessonId, '.venv'))).toBe(false);
  });

  it('ensure maps exit 127 to UvMissingError with the fix text', async () => {
    const m = mgr(fakeMachine('local', { FAKE_EXIT: '127' }));
    const e = await m.ensure(lessonId).catch((x) => x);
    expect(e).toBeInstanceOf(UvMissingError);
    expect(e.fix).toBe('Install uv on this computer: curl -LsSf https://astral.sh/uv/install.sh | sh');
  });

  it('ensure reports the last 3 stderr lines of another uv failure', async () => {
    const m = mgr(fakeMachine('local', { FAKE_EXIT: '2' }));
    await expect(m.ensure(lessonId)).rejects.toThrow(/exit 2/);
  });
  it('a failed exists check fails ensure instead of treating a project folder as a plain one', async () => {
    repo.addFolder(lessonId, folder, true);
    fs.writeFileSync(path.join(folder, 'pyproject.toml'), '[project]\nname="proj"\n');
    const fm = fakeMachine();
    const m = mgr({ ...fm, async exists() { throw new Error("Couldn't check pyproject.toml on the server: channel open failed"); } });
    await expect(m.ensure(lessonId)).rejects.toThrow(/channel open failed/);
    expect(calls()).toEqual([]);
    expect(repo.getEnv(lessonId)).toBeNull();
  });
  it('checkUv for a run waits for the SSH slot: never alongside another uv', async () => {
    const m = mgr({ ...fakeMachine('ssh:h', { FAKE_SLEEP: '300' }), kind: 'ssh' });
    const installing = m.install(lessonId, [{ pkg: 'numpy', reason: 'import' }]);
    const end = Date.now() + 5000;
    while (!lines().some((l) => l.startsWith('start ')) && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    const check = await m.checkUv({ ...fakeMachine('ssh:h', { FAKE_SLEEP: '300' }), kind: 'ssh' });
    expect(check.ok).toBe(true);
    await installing;
    const seq = lines().map((l) => l.split(' ')[0]);
    expect(seq.join(',')).toBe(Array(seq.length / 2).fill('start,end').join(','));
    expect(calls()).toContain('--version');
  });
});
