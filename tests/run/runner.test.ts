import { describe, it, expect, afterEach } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RUNNER_SCRIPT, RUNNER_VERSION } from '@/lib/run/runnerScript';

const PY = path.resolve(__dirname, '../../src/lib/run/lerna_runner.py');
const probe = (code: string, args: string[] = []) => spawnSync('python3', [...args, '-c', code], { encoding: 'utf8' });
const hasPython = probe('print(1)').status === 0;
const hasMpl = hasPython && probe('import matplotlib').status === 0;

type Ev = { ev: string; id?: string; [k: string]: any };
interface Session { child: ChildProcess; events: Ev[]; send(req: object): void; until(ev: string, id?: string, ms?: number): Promise<Ev>; done(id: string, ms?: number): Promise<Ev>; of(ev: string, id: string): Ev[] }

const children: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const c of children.splice(0)) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function start(args: string[] = [], env: NodeJS.ProcessEnv = process.env, python = 'python3'): Session {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-runner-'));
  dirs.push(cwd);
  const child = spawn(python, [...args, '-u', PY], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(child);
  const events: Ev[] = [];
  let buf = '';
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (line.trim()) events.push(JSON.parse(line));
    }
  });
  const until = async (ev: string, id?: string, ms = 8000): Promise<Ev> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = events.find((e) => e.ev === ev && (id === undefined || e.id === id));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`timeout waiting for ${ev} ${id ?? ''}; got ${JSON.stringify(events).slice(0, 500)}`);
  };
  return {
    child, events,
    send: (req) => { child.stdin!.write(JSON.stringify(req) + '\n'); },
    until,
    done: (id, ms) => until('done', id, ms),
    of: (ev, id) => events.filter((e) => e.ev === ev && e.id === id),
  };
}

describe.skipIf(!hasPython)('lerna_runner.py', () => {
  it('ready reports the python version', async () => {
    const s = start();
    const ready = await s.until('ready');
    expect(ready.python).toMatch(/^3\.\d+/);
  });

  it('namespace persists across execs', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: 'a = 2' });
    await s.done('a');
    s.send({ op: 'exec', id: 'b', code: 'a * 21' });
    expect((await s.done('b')).status).toBe('ok');
    expect(s.of('value', 'b')[0].text).toBe('42');
  });

  it('stdout, C-level writes and stderr are captured in order before done', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: 'print("x"); import os; os.write(1, b"y\\n"); import sys; print("z", file=sys.stderr)' });
    await s.done('a');
    const idx = s.events.findIndex((e) => e.ev === 'done' && e.id === 'a');
    const before = s.events.slice(0, idx);
    expect(before.filter((e) => e.ev === 'stdout').map((e) => e.text).join('')).toBe('x\ny\n');
    expect(before.filter((e) => e.ev === 'stderr').map((e) => e.text).join('')).toBe('z\n');
  });

  it('errors carry ename and a <block> traceback', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: '1/0' });
    const d = await s.done('a');
    const err = s.of('error', 'a')[0];
    expect(err.ename).toBe('ZeroDivisionError');
    expect(err.traceback).toContain('<block>');
    expect(err.traceback).not.toContain('lerna_runner');
    expect(d.status).toBe('error');
  });

  it('reports a SyntaxError in an exec and still sends done', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: 'def (' });
    const d = await s.done('a');
    expect(s.of('error', 'a')[0].ename).toBe('SyntaxError');
    expect(d.status).toBe('error');
  });

  it('input() raises EOFError', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: 'input()' });
    await s.done('a', 2000);
    expect(s.of('error', 'a')[0].ename).toBe('EOFError');
  });

  it('interrupt stops a sleeping block and the session survives', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: 'import time; time.sleep(30)' });
    await new Promise((r) => setTimeout(r, 300));
    s.send({ op: 'interrupt' });
    const d = await s.done('a', 3000);
    expect(d.status).toBe('interrupted');
    expect(s.of('error', 'a')).toHaveLength(0);
    s.send({ op: 'exec', id: 'b', code: '1+1' });
    await s.done('b');
    expect(s.of('value', 'b')[0].text).toBe('2');
  });

  it('caps text output and reports truncation once', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: 'for i in range(10**6): print(i)' });
    const d = await s.done('a', 30000);
    const total = s.of('stdout', 'a').map((e) => e.text).join('').length;
    expect(total).toBeLessThanOrEqual(200000);
    expect(total).toBeGreaterThan(100000);
    expect(s.of('truncated', 'a')).toHaveLength(1);
    expect(d.status).toBe('ok');
  }, 40000);

  it('missing excludes stdlib, builtins and findable modules', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'missing', id: 'm', code: 'import os, sys, json\nimport surely_not_a_module_xyz.sub\nfrom collections import abc\nfrom . import rel\ndef f():\n  import another_missing_q' });
    const m = await s.until('missing', 'm');
    expect(m.modules).toEqual(['another_missing_q', 'surely_not_a_module_xyz']);
  });

  it('missing reports a syntax error', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'missing', id: 'm', code: 'def (' });
    const e = await s.until('syntax', 'm');
    expect(typeof e.evalue).toBe('string');
  });

  it('invalidate, ping and prelude answer', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'invalidate', id: 'i' });
    await s.until('ok', 'i');
    s.send({ op: 'ping', id: 'p' });
    expect((await s.until('pong', 'p')).python).toMatch(/^3\.\d+/);
    s.send({ op: 'prelude', id: 'r' });
    expect(Array.isArray((await s.until('prelude', 'r')).names)).toBe(true);
  });

  it('prelude binds nothing when torch/numpy are absent', async () => {
    const env = { ...process.env }; delete env.PYTHONPATH;
    const s = start(['-I'], env);
    await s.until('ready');
    s.send({ op: 'missing', id: 'm', code: 'import torch' });
    const m = await s.until('missing', 'm');
    s.send({ op: 'prelude', id: 'r' });
    const p = await s.until('prelude', 'r');
    if (m.modules.includes('torch')) expect(p.names).not.toContain('torch');
    else expect(p.names).toContain('torch');
  });

  it('exits cleanly when stdin closes', async () => {
    const s = start();
    await s.until('ready');
    s.child.stdin!.end();
    const code = await new Promise((r) => s.child.on('exit', (c) => r(c)));
    expect(code).toBe(0);
  });

  it('a figure that fails to render is reported and later figures still come out', async () => {
    const s = start();
    await s.until('ready');
    const code = [
      'import sys, types',
      'class Fig:',
      '    def __init__(self, bad): self.bad = bad',
      '    def savefig(self, buf, **kw):',
      '        if self.bad: raise RuntimeError("boom")',
      '        buf.write(b"\\x89PNGfake")',
      'm = types.ModuleType("matplotlib.pyplot")',
      'm.get_fignums = lambda: [1, 2]',
      'm.figure = lambda n: Fig(n == 1)',
      'm.close = lambda *a: None',
      'sys.modules["matplotlib.pyplot"] = m',
    ].join('\n');
    s.send({ op: 'exec', id: 'a', code });
    const d = await s.done('a');
    expect(d.status).toBe('ok');
    expect(s.of('image', 'a')).toHaveLength(1);
    expect(s.of('stderr', 'a').map((e) => e.text).join('')).toContain('figure 1 could not be rendered: RuntimeError: boom');
  });

  it('rapid exec and interrupt pairs always get exactly one done, and the session survives', async () => {
    const s = start();
    await s.until('ready');
    for (let i = 0; i < 40; i++) {
      s.send({ op: 'exec', id: `r${i}`, code: 'pass' });
      s.send({ op: 'interrupt' });
    }
    s.send({ op: 'exec', id: 'last', code: '6*7' });
    await s.done('last', 15000);
    expect(s.of('value', 'last')[0].text).toBe('42');
    for (let i = 0; i < 40; i++) expect(s.of('done', `r${i}`)).toHaveLength(1);
  }, 30000);

  it('bounds a huge exception message', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: 'raise ValueError("x" * 10**8)' });
    const d = await s.done('a', 20000);
    const err = s.of('error', 'a')[0];
    expect(err.evalue.length).toBeLessThanOrEqual(10000);
    expect(err.traceback.length).toBeLessThanOrEqual(10000);
    expect(err.traceback).toContain('ValueError');
    expect(d.status).toBe('error');
  }, 30000);

  // Python 3.9-3.11 raise ValueError (not SyntaxError) from ast.parse on a NUL byte: the main loop's catch-all
  // must answer the op instead of the runner dying. /usr/bin/python3 on macOS is 3.9.
  const nulPythons = ['python3', ...['/usr/bin/python3'].filter((p) => fs.existsSync(p) && spawnSync(p, ['-c', 'print(1)']).status === 0)];
  it.each(nulPythons)('code with a NUL byte gets a reply and the session survives (%s)', async (python) => {
    const s = start([], process.env, python);
    await s.until('ready');
    s.send({ op: 'missing', id: 'm', code: 'import os\x00' });
    const m = await Promise.race([s.until('missing', 'm'), s.until('syntax', 'm')]);
    if (m.ev === 'missing') expect(m.modules).toEqual([]);
    s.send({ op: 'exec', id: 'e', code: 'x = 1\x00' });
    expect((await s.done('e')).status).toBe('error');
    s.send({ op: 'exec', id: 'f', code: 'print(40 + 2)' });
    expect((await s.done('f')).status).toBe('ok');
    expect(s.of('stdout', 'f').map((e) => e.text).join('')).toBe('42\n');
    s.send({ op: 'ping', id: 'p' });
    await s.until('pong', 'p');
    expect(s.child.exitCode).toBeNull();
  }, 20000);

  it('RUNNER_SCRIPT is the .py file and ends with the end marker', () => {
    expect(RUNNER_SCRIPT).toBe(fs.readFileSync(PY, 'utf8'));
    expect(RUNNER_SCRIPT.trimEnd().split('\n').pop()).toBe(`# lerna-runner-end v${RUNNER_VERSION}`);
  });

  it.skipIf(!hasMpl)('captures a matplotlib figure', async () => {
    const s = start();
    await s.until('ready');
    s.send({ op: 'exec', id: 'a', code: 'import matplotlib.pyplot as plt; plt.plot([1,2])' });
    await s.done('a', 30000);
    const imgs = s.of('image', 'a');
    expect(imgs).toHaveLength(1);
    expect(Buffer.from(imgs[0].png, 'base64').subarray(0, 4).toString('latin1')).toBe('\x89PNG');
  }, 40000);
});
