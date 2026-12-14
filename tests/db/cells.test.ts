import { describe, it, expect } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';

const setup = () => {
  const db = openDb(':memory:');
  const repo = createRepo(db);
  const l = repo.createLesson('X');
  return { db, repo, l };
};
const ref = (i = 0, messageId = 'm1') => ({ kind: 'lesson' as const, messageId, index: i });

describe('code cells', () => {
  it('an interrupted rerun reports once, without the old output', () => {
    const { repo, l } = setup();
    repo.startCell(l.id, ref(), 'h', 'old');
    repo.finishCell('m1', 0, { status: 'ok', output: [{ type: 'stdout', text: 'old\n' }], durationMs: 3, installs: [{ pkg: 'x', version: null, at: 1, reason: 'import' }] });
    repo.startCell(l.id, ref(), 'h', 'new');
    repo.markInterruptedCells();
    const u = repo.unreportedRuns(l.id);
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({ status: 'interrupted', output: null, installs: null, durationMs: null, lastCode: 'new' });
    expect(u[0].ranAt).not.toBeNull();
  });

  it('saveEdit keeps run output; startCell keeps the edit', () => {
    const { repo, l } = setup();
    repo.startCell(l.id, ref(), 'h', 'a');
    repo.finishCell('m1', 0, { status: 'ok', output: [{ type: 'stdout', text: 'a' }], durationMs: 1, installs: [] });
    repo.saveEdit(l.id, ref(), 'h', 'b');
    expect(repo.getCell('m1', 0)!.output).toEqual([{ type: 'stdout', text: 'a' }]);
    repo.startCell(l.id, ref(), 'h', 'b');
    expect(repo.getCell('m1', 0)!.editedCode).toBe('b');
  });

  it('putEnv keeps the first createdAt', () => {
    const { repo, l } = setup();
    const e = { machine: 'local', dir: '/d', cwd: '/d', kind: 'managed' as const, linked: false };
    repo.putEnv(l.id, { ...e, createdAt: 5 });
    repo.putEnv(l.id, { ...e, createdAt: 99 });
    expect(repo.getEnv(l.id)!.createdAt).toBe(5);
  });

  it('saveEdit upserts and Reset clears', () => {
    const { repo, l } = setup();
    const c = repo.saveEdit(l.id, ref(), 'h1', 'print(1)');
    expect(c).toMatchObject({ lessonId: l.id, kind: 'lesson', messageId: 'm1', index: 0, originalHash: 'h1', editedCode: 'print(1)', status: null, reported: false });
    expect(repo.saveEdit(l.id, ref(), 'h1', 'print(2)').editedCode).toBe('print(2)');
    expect(repo.listCells(l.id)).toHaveLength(1);
    expect(repo.saveEdit(l.id, ref(), 'h1', null).editedCode).toBeNull();
    expect(repo.getCell('m1', 0)!.editedCode).toBeNull();
    expect(repo.getCell('m1', 9)).toBeNull();
  });

  it('startCell then finishCell stores output and status', () => {
    const { repo, l } = setup();
    repo.startCell(l.id, ref(), 'h1', 'print(1)');
    expect(repo.getCell('m1', 0)).toMatchObject({ status: 'running', lastCode: 'print(1)', reported: false });
    const installs = [{ pkg: 'numpy', version: '2.0', at: 5, reason: 'import' as const }];
    repo.finishCell('m1', 0, { status: 'ok', output: [{ type: 'stdout', text: '1\n' }], durationMs: 12, installs });
    const c = repo.getCell('m1', 0)!;
    expect(c).toMatchObject({ status: 'ok', durationMs: 12, output: [{ type: 'stdout', text: '1\n' }], installs });
    expect(c.ranAt).toBeGreaterThan(0);
  });

  it('markInterruptedCells turns running into interrupted', () => {
    const { repo, l } = setup();
    repo.startCell(l.id, ref(0), 'h', 'a');
    repo.startCell(l.id, ref(1), 'h', 'b');
    repo.finishCell('m1', 1, { status: 'ok', output: [], durationMs: 1, installs: [] });
    expect(repo.markInterruptedCells()).toBe(1);
    expect(repo.getCell('m1', 0)!.status).toBe('interrupted');
    expect(repo.getCell('m1', 1)!.status).toBe('ok');
  });

  it('unreportedRuns excludes running and reported; markReported ignores a stale ranAt', () => {
    const { repo, l } = setup();
    repo.startCell(l.id, ref(0), 'h', 'a');
    repo.startCell(l.id, ref(1), 'h', 'b');
    repo.finishCell('m1', 1, { status: 'ok', output: [], durationMs: 1, installs: [] });
    expect(repo.unreportedRuns(l.id).map((c) => c.index)).toEqual([1]);
    const ranAt = repo.getCell('m1', 1)!.ranAt!;
    repo.markReported('m1', 1, ranAt - 1);
    expect(repo.unreportedRuns(l.id)).toHaveLength(1);
    repo.markReported('m1', 1, ranAt);
    expect(repo.unreportedRuns(l.id)).toEqual([]);
    repo.startCell(l.id, ref(1), 'h', 'b');
    expect(repo.getCell('m1', 1)!.reported).toBe(false);
  });

  it('packages are per env dir', () => {
    const { repo, l } = setup();
    const p = { pkg: 'numpy', version: '2.0', auto: true, reason: 'import' as const, addedAt: 1 };
    repo.putPackage(l.id, '/a', p);
    repo.putPackage(l.id, '/a', { ...p, version: '2.1' });
    repo.putPackage(l.id, '/b', { ...p, pkg: 'torch', reason: null });
    expect(repo.listPackages(l.id, '/a')).toEqual([{ ...p, version: '2.1' }]);
    expect(repo.listPackages(l.id, '/b').map((x) => x.pkg)).toEqual(['torch']);
    repo.deletePackages(l.id, '/a');
    expect(repo.listPackages(l.id, '/a')).toEqual([]);
    expect(repo.listPackages(l.id, '/b')).toHaveLength(1);
  });

  it('env upserts and deletes', () => {
    const { repo, l } = setup();
    const e = { machine: 'local', dir: '/d', cwd: '/c', kind: 'managed' as const, linked: true };
    repo.putEnv(l.id, { ...e, createdAt: 7 });
    expect(repo.getEnv(l.id)).toEqual({ ...e, createdAt: 7 });
    repo.putEnv(l.id, { ...e, dir: '/e', createdAt: 8 });
    expect(repo.getEnv(l.id)!.dir).toBe('/e');
    repo.deleteEnv(l.id);
    expect(repo.getEnv(l.id)).toBeNull();
  });

  it('created files ledger is per lesson, machine and folder', () => {
    const { repo, l } = setup();
    repo.addCreatedFile(l.id, 'local', '/p/pyproject.toml');
    repo.addCreatedFile(l.id, 'local', '/p/.venv');
    repo.addCreatedFile(l.id, 'local', '/p/sub/uv.lock');
    repo.addCreatedFile(l.id, 'ssh:h', '/p/uv.lock');
    expect(repo.createdFiles(l.id, 'local', '/p').sort()).toEqual(['.venv', 'pyproject.toml']);
    repo.forgetCreatedFiles(l.id, 'local', '/p');
    expect(repo.createdFiles(l.id, 'local', '/p')).toEqual([]);
    expect(repo.createdFiles(l.id, 'ssh:h', '/p')).toEqual(['uv.lock']);
  });

  it('cells cascade with their lesson', () => {
    const { db, repo, l } = setup();
    repo.saveEdit(l.id, ref(), 'h', 'x');
    repo.putEnv(l.id, { machine: 'local', dir: '/d', cwd: '/d', kind: 'managed', linked: false, createdAt: 1 });
    repo.putPackage(l.id, '/d', { pkg: 'numpy', version: null, auto: true, reason: null, addedAt: 1 });
    db.prepare('DELETE FROM lessons WHERE id = ?').run(l.id);
    for (const t of ['code_cells', 'lesson_env', 'lesson_packages'])
      expect(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get()).toEqual({ n: 0 });
  });
});
