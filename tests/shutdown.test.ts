import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { exitWhenOrphaned } from '@/lib/shutdown';

const ROOT = path.resolve(__dirname, '..');
const FAKE = path.join(ROOT, 'tests/fixtures/fake-claude.mjs');
const SCRIPT = path.join(ROOT, 'tests/fixtures/orphan-server.ts');

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor(cond: () => boolean, ms = 10_000) {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('exitWhenOrphaned', () => {
  it('calls exit when stdin ends (the parent closed the pipe or died)', async () => {
    const stdin = new PassThrough();
    let code: number | null = null;
    exitWhenOrphaned(stdin, (c) => { code = c; });
    expect(code).toBeNull();
    stdin.end();
    await waitFor(() => code !== null, 1000);
    expect(code).toBe(0);
  });
});

describe('server shutdown', () => {
  /** Starts the stand-in server; resolves once it holds the lock and its claude child is running. */
  async function start(watchStdin: boolean) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-shutdown-'));
    const pidfile = path.join(home, 'claude.pid');
    const child = spawn(process.execPath, ['--import', 'tsx', SCRIPT], {
      cwd: ROOT,
      env: { ...process.env, LERNA_HOME: home, FAKE_BIN: FAKE, FAKE_CLAUDE_MODE: 'hang', FAKE_CLAUDE_PIDFILE: pidfile, WATCH_STDIN: watchStdin ? '1' : '0' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    await waitFor(() => out.includes('ready') && fs.existsSync(pidfile));
    const claudePid = Number(fs.readFileSync(pidfile, 'utf8'));
    expect(alive(claudePid)).toBe(true);
    expect(fs.existsSync(path.join(home, 'server.lock'))).toBe(true);
    return { child, exited, home, claudePid };
  }

  it('when stdin closes: exits, releases the lock and kills its claude children', async () => {
    const s = await start(true);
    s.child.stdin.end();
    expect(await s.exited).toBe(0);
    expect(fs.existsSync(path.join(s.home, 'server.lock'))).toBe(false);
    await waitFor(() => !alive(s.claudePid));
  }, 20_000);

  it('on SIGTERM: releases the lock and kills its claude children', async () => {
    const s = await start(false);
    s.child.kill('SIGTERM');
    await s.exited;
    expect(fs.existsSync(path.join(s.home, 'server.lock'))).toBe(false);
    await waitFor(() => !alive(s.claudePid));
  }, 20_000);
});
