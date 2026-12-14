import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { freePort, serverEnv, startServer, type RunningServer } from '../../desktop/server';

describe('freePort', () => {
  it('returns a port that can be bound on 127.0.0.1', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    await new Promise<void>((resolve, reject) => {
      const s = net.createServer().once('error', reject).listen(port, '127.0.0.1', () => s.close(() => resolve()));
    });
  });
});

describe('serverEnv', () => {
  it('sets the server variables and passes the rest through', () => {
    const env = serverEnv({ LERNA_HOME: '/x', PATH: '/bin', PORT: '3000', HOSTNAME: 'box.local', NODE_ENV: 'test' }, 4321);
    expect(env).toMatchObject({
      LERNA_HOME: '/x', PATH: '/bin', PORT: '4321', HOSTNAME: '127.0.0.1', LERNA_DESKTOP: '1', ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production',
    });
  });
});

describe('startServer', () => {
  let running: RunningServer | null = null;
  afterEach(async () => { await running?.stop(); running = null; });

  const script = (body: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-desktop-'));
    const file = path.join(dir, 'server.cjs');
    fs.writeFileSync(file, body);
    return file;
  };

  it('waits until the server answers, and stop() ends it', async () => {
    const serverJs = script(`require('http').createServer((q, r) => r.end(JSON.stringify({
      host: process.env.HOSTNAME, desktop: process.env.LERNA_DESKTOP, home: process.env.LERNA_HOME })))
      .listen(+process.env.PORT, process.env.HOSTNAME);`);
    running = await startServer({ serverJs, execPath: process.execPath, env: { ...process.env, LERNA_HOME: '/tmp/h' } });
    expect(running.url).toBe(`http://127.0.0.1:${running.port}`);
    expect(await (await fetch(running.url)).json()).toEqual({ host: '127.0.0.1', desktop: '1', home: '/tmp/h' });
    await running.stop();
    await expect(fetch(running.url)).rejects.toThrow();
  });

  it('rejects when the server exits before answering (after one retry)', async () => {
    const counter = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-desktop-')), 'n');
    const serverJs = script(`require('fs').appendFileSync(${JSON.stringify(counter)}, 'x'); process.exit(3);`);
    await expect(startServer({ serverJs, execPath: process.execPath })).rejects.toThrow(/exited early/);
    expect(fs.readFileSync(counter, 'utf8')).toBe('xx');
  });

  it('retries once on a fresh port when the first start exits early (port race)', async () => {
    const counter = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-desktop-')), 'n');
    const serverJs = script(`const fs = require('fs'); const c = ${JSON.stringify(counter)};
      const n = fs.existsSync(c) ? fs.readFileSync(c, 'utf8').length : 0; fs.appendFileSync(c, 'x');
      if (n === 0) process.exit(1);
      require('http').createServer((q, r) => r.end('ok')).listen(+process.env.PORT, process.env.HOSTNAME);`);
    running = await startServer({ serverJs, execPath: process.execPath });
    expect(await (await fetch(running.url)).text()).toBe('ok');
    expect(fs.readFileSync(counter, 'utf8')).toBe('xx');
  });

  it('gives the server a stdin pipe, so it sees EOF when Electron dies', async () => {
    // A parent (standing in for Electron) starts the server, prints its pid, then is SIGKILLed.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-desktop-'));
    const serverJs = script(`process.stdin.on('end', () => process.exit(0)); process.stdin.resume();
      require('http').createServer((q, r) => r.end(String(process.pid))).listen(+process.env.PORT, process.env.HOSTNAME);`);
    const parentJs = path.join(dir, 'parent.mts');
    fs.writeFileSync(parentJs, `import { startServer } from ${JSON.stringify(path.resolve(__dirname, '../../desktop/server.ts'))};
      const s = await startServer({ serverJs: ${JSON.stringify(serverJs)}, execPath: process.execPath });
      process.stdout.write(await (await fetch(s.url)).text() + '\\n');
      process.kill(process.pid, 'SIGKILL');`);
    const parent = spawn(process.execPath, ['--import', 'tsx', parentJs], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    parent.stdout.on('data', (d) => { out += d; });
    await new Promise((r) => parent.on('exit', r));
    const pid = Number(out.trim());
    expect(pid).toBeGreaterThan(0);
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const until = Date.now() + 5000;
    while (alive() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    if (alive()) process.kill(pid, 'SIGKILL');
    expect(alive()).toBe(false);
  }, 20_000);
});
