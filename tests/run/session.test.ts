import { describe, it, expect, afterEach } from 'vitest';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { RunnerSession, createSessionPool } from '@/lib/run/session';

const PY = path.resolve(__dirname, '../../src/lib/run/lerna_runner.py');
const hasPython = spawnSync('python3', ['-c', 'print(1)']).status === 0;

const children: ChildProcessWithoutNullStreams[] = [];
afterEach(() => { for (const c of children.splice(0)) { try { c.kill('SIGKILL'); } catch { /* gone */ } } });

function spawnRunner() {
  const c = spawn('python3', ['-u', PY], { stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(c);
  return c;
}
async function newSession() { const s = new RunnerSession(spawnRunner()); await s.ready(); return s; }
async function collect(it: AsyncIterable<Record<string, unknown>>) { const out: Record<string, unknown>[] = []; for await (const e of it) out.push(e); return out; }
const exec = (code: string) => ({ op: 'exec', code });
const waitFor = async (f: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 20)); expect(f()).toBe(true); };

describe.skipIf(!hasPython)('RunnerSession', () => {
  it('request streams exec events and ends at done', async () => {
    const s = await newSession();
    const evs = await collect(s.request(exec('print("hi")\n1+1')));
    expect(evs.some((e) => e.ev === 'stdout')).toBe(true);
    expect(evs.at(-1)).toMatchObject({ ev: 'done', status: 'ok' });
    expect(s.busy).toBe(false);
  });

  it('two sessions keep separate namespaces', async () => {
    const a = await newSession(), b = await newSession();
    await collect(a.request(exec('x = 41')));
    const evs = await collect(b.request(exec('print(x)')));
    expect(evs.some((e) => e.ev === 'error')).toBe(true);
    const ok = await collect(a.request(exec('print(x + 1)')));
    expect(ok.some((e) => e.ev === 'error')).toBe(false);
  });

  it('a dead process ends pending requests with exit', async () => {
    const s = await newSession();
    const evs = await collect(s.request(exec('import os; os._exit(3)')));
    expect(evs.at(-1)).toMatchObject({ ev: 'exit', code: 3 });
    expect(s.alive).toBe(false);
    expect(s.busy).toBe(false);
    expect(await collect(s.request({ op: 'ping' }))).toEqual([expect.objectContaining({ ev: 'exit', code: 3 })]);
  });

  it('ready rejects with the stderr tail when the process exits first', async () => {
    const c = spawn('python3', ['-c', 'import sys; sys.stderr.write("boom\\n\\n"); sys.exit(2)'], { stdio: ['pipe', 'pipe', 'pipe'] });
    children.push(c);
    await expect(new RunnerSession(c).ready()).rejects.toThrow(/boom/);
  });

  it('a runner that prints done and exits at once still yields done, not exit', async () => {
    const script = `process.stdout.write('{"ev":"ready","python":"x"}\\n');
process.stdin.once('data', (d) => { const id = JSON.parse(String(d).split('\\n')[0]).id; process.stdout.write(JSON.stringify({ev:'done',id,status:'ok'})+'\\n'); process.exit(0); });`;
    const c = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
    children.push(c);
    const s = new RunnerSession(c);
    await s.ready();
    const evs = await collect(s.request(exec('1')));
    expect(evs).toEqual([expect.objectContaining({ ev: 'done', status: 'ok' })]);
  });

  it('an abandoned exec keeps the session busy until it finishes', async () => {
    const s = await newSession();
    for await (const _ of s.request(exec('import time; print("go", flush=True); time.sleep(1)'))) break;
    expect(s.busy).toBe(true);
    await waitFor(() => !s.busy, 5000);
    expect(s.alive).toBe(true);
  });

  it('routes ping replies by id', async () => {
    const s = await newSession();
    const [a, b] = await Promise.all([collect(s.request({ op: 'ping' })), collect(s.request({ op: 'ping' }))]);
    expect(a).toHaveLength(1); expect(b).toHaveLength(1);
    expect(a[0].ev).toBe('pong');
  });
});

describe.skipIf(!hasPython)('session pool', () => {
  const mk = (o: { max: number; idleMs: number }) => {
    const started: string[] = [];
    const pool = createSessionPool({ ...o, start: async (id) => { started.push(id); return newSession(); } });
    return { pool, started };
  };

  it('pool reuses the live session of a lesson', async () => {
    const { pool, started } = mk({ max: 3, idleMs: 60_000 });
    const [a, b] = await Promise.all([pool.get('l1'), pool.get('l1')]);
    expect(a).toBe(b);
    expect(await pool.get('l1')).toBe(a);
    expect(started).toEqual(['l1']);
    expect(pool.peek('l1')).toBe(a);
    pool.closeAll();
  });

  it('pool evicts the least recently used idle session past max', async () => {
    const { pool } = mk({ max: 2, idleMs: 60_000 });
    const a = await pool.get('a');
    await new Promise((r) => setTimeout(r, 5));
    const b = await pool.get('b');
    await new Promise((r) => setTimeout(r, 5));
    await pool.get('c');
    await waitFor(() => !a.alive);
    expect(b.alive).toBe(true);
    expect(pool.peek('a')).toBeNull();
    pool.closeAll();
  });

  it('pool never evicts a busy session and waits for it to go idle', async () => {
    const { pool } = mk({ max: 1, idleMs: 60_000 });
    const a = await pool.get('a');
    const run = a.request(exec('import time; time.sleep(0.5)'));
    const next = pool.get('b');
    expect(a.alive).toBe(true);
    await collect(run);
    const b = await next;
    await waitFor(() => !a.alive);
    expect(b.alive).toBe(true);
    pool.closeAll();
  });

  it('pool does not evict a session whose exec iterator was abandoned', async () => {
    const { pool } = mk({ max: 1, idleMs: 60_000 });
    const a = await pool.get('a');
    for await (const _ of a.request(exec('import time; print("go", flush=True); time.sleep(1)'))) break;
    const next = pool.get('b');
    await new Promise((r) => setTimeout(r, 300));
    expect(a.alive).toBe(true);
    const b = await next;
    expect(a.busy).toBe(false);
    expect(b.alive).toBe(true);
    pool.closeAll();
  });

  it('get on a hit refreshes lastUsed', async () => {
    const { pool } = mk({ max: 3, idleMs: 60_000 });
    const a = await pool.get('a');
    a.lastUsed = 0;
    await pool.get('a');
    expect(a.lastUsed).toBeGreaterThan(0);
    pool.closeAll();
  });

  it('a waiter proceeds when a death frees a slot (does not count its own start)', async () => {
    const { pool } = mk({ max: 2, idleMs: 60_000 });
    const a = await pool.get('a');
    const b = await pool.get('b');
    const run = a.request(exec('import time; time.sleep(5)'));
    void run;
    const rb = b.request(exec('import time; time.sleep(0.4); import os; os._exit(1)'));
    const c = pool.get('c');
    await collect(rb);
    expect((await c).alive).toBe(true);
    expect(a.alive).toBe(true);
    pool.closeAll();
  });

  it('pool closes idle sessions after idleMs', async () => {
    const { pool } = mk({ max: 3, idleMs: 50 });
    const a = await pool.get('a');
    await waitFor(() => !a.alive);
    expect(pool.peek('a')).toBeNull();
  });

  it('a dead session is replaced on the next get', async () => {
    const { pool, started } = mk({ max: 3, idleMs: 60_000 });
    const a = await pool.get('a');
    await collect(a.request(exec('import os; os._exit(1)')));
    const b = await pool.get('a');
    expect(b).not.toBe(a);
    expect(started).toEqual(['a', 'a']);
    pool.closeAll();
  });

  it('pool.closeAll kills every session', async () => {
    const { pool } = mk({ max: 3, idleMs: 60_000 });
    const ss = [await pool.get('a'), await pool.get('b')];
    pool.closeAll();
    await waitFor(() => ss.every((s) => !s.alive));
    expect(pool.peek('a')).toBeNull();
  });
});
