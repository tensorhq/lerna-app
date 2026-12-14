/**
 * Real uv, real runner, local machine, temp LERNA_HOME. Needs network (installs six and tomli-w), so it only runs with
 * LERNA_REAL_UV=1 (it uses your normal uv cache, but a temp LERNA_HOME, never ~/.lerna):
 *   LERNA_REAL_UV=1 npx vitest run tests/run/uv.real.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import { createEnvManager } from '@/lib/run/env';
import { checkUv, localMachine, locateUv } from '@/lib/run/machine';
import { createRunService } from '@/lib/run/service';
import { createSessionPool } from '@/lib/run/session';
import type { CellRef, RunEvent } from '@/lib/run/types';

const REAL = process.env.LERNA_REAL_UV === '1';
const fence = (code: string) => '```python\n' + code + '\n```';
const ref = (messageId: string): CellRef => ({ kind: 'lesson', messageId, index: 0 });
async function collect(it: AsyncIterable<RunEvent>) { const out: RunEvent[] = []; for await (const e of it) out.push(e); return out; }
const done = (evs: RunEvent[]) => evs.find((e) => e.type === 'done') as Extract<RunEvent, { type: 'done' }>;

describe.skipIf(!REAL)('real uv', () => {
  let home: string;
  let repo: Repo;
  let lessonId: string;
  let pool: ReturnType<typeof createSessionPool>;
  let runs: ReturnType<typeof createRunService>;
  let envs: ReturnType<typeof createEnvManager>;

  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-realuv-'));
    const uvBin = locateUv() ?? path.join(os.homedir(), '.local', 'bin', 'uv');
    const machine = localMachine(home, { uvBin });
    repo = createRepo(openDb(':memory:'));
    lessonId = repo.createLesson('Python').id;
    envs = createEnvManager({ repo, machine: () => machine });
    pool = createSessionPool({ max: 3, idleMs: 60_000, start: (id) => runs.startSession(id) });
    runs = createRunService({ repo, env: envs, pool, machine: () => machine, checkUv, timeoutMs: () => 10 * 60_000 });
  });
  afterAll(() => {
    pool?.closeAll();
    if (home) fs.rmSync(home, { recursive: true, force: true });
  });

  it('installs an imported package, retries after a ModuleNotFoundError, and Reset removes .venv', async () => {
    const m1 = repo.addMessage(lessonId, 'teacher', fence('import six; six.__version__'));
    const evs1 = await collect(runs.run(lessonId, ref(m1.id), 'import six; six.__version__'));
    const d1 = done(evs1);
    expect(d1.status).toBe('ok');
    expect(d1.installs.map((i) => i.pkg)).toContain('six');
    const v = evs1.find((e) => e.type === 'value') as { text: string } | undefined;
    expect(v?.text).toMatch(/^'\d+\.\d+/);

    const code2 = '__import__("tomli_w").__name__';
    const m2 = repo.addMessage(lessonId, 'teacher', fence(code2));
    const evs2 = await collect(runs.run(lessonId, ref(m2.id), code2));
    expect(done(evs2).status).toBe('ok');
    expect(done(evs2).installs.map((i) => i.pkg.replace('_', '-'))).toContain('tomli-w');
    expect(evs2).toContainEqual({ type: 'value', text: "'tomli_w'" });

    const venv = path.join(home, 'lessons', lessonId, '.venv');
    expect(fs.existsSync(venv)).toBe(true);
    pool.closeAll();
    await envs.reset(lessonId);
    expect(fs.existsSync(venv)).toBe(false);
  }, 300_000);
});
