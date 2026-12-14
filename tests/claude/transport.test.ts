import { describe, it, expect, beforeEach } from 'vitest';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SSH_MAX_CONCURRENT, localTransport, shellQuote, sshArgs, sshControlDir, sshDestination, sshExecArgs, validSshHost, type Transport } from '@/lib/claude/transport';
import { createCliRunner } from '@/lib/claude/runner';
import type { ClaudeEvent } from '@/lib/claude/stream';

const FAKE = path.resolve(__dirname, '../fixtures/fake-claude.mjs');

describe('sshArgs', () => {
  it('is exactly the documented array', () => {
    expect(sshArgs('box', 'id-1', ['-p', '--setting-sources', ''], '/h/.lerna/ssh')).toEqual([
      '-o', 'BatchMode=yes', '-o', 'ControlMaster=auto', '-o', 'ControlPath=/h/.lerna/ssh/%C', '-o', 'ControlPersist=10m',
      '-o', 'ServerAliveInterval=15', '--', 'box', '~/.lerna-remote/bin/lerna-claude', "'id-1'", "'-p'", "'--setting-sources'", "''",
    ]);
  });

  it('turns user@host:port into an ssh:// destination (ssh itself has no host:port form)', () => {
    expect(sshDestination('wu@home.lan:2222')).toBe('ssh://wu@home.lan:2222');
    expect(sshDestination('home')).toBe('home');
    expect(sshDestination('wu@home')).toBe('wu@home');
    expect(sshDestination('ssh://wu@home:22')).toBe('ssh://wu@home:22');
  });

  it('shellQuote handles quotes, empties and newlines', () => {
    expect(shellQuote('')).toBe("''");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });

  // ssh joins everything after the host with spaces and hands it to the remote login shell (`$SHELL -c`).
  // Run that exact string locally under sh, bash and zsh, with a stand-in helper that prints its args.
  const tricky = ['-p', '--setting-sources', '', '--tools', '', '--append-system-prompt', "It's a \"test\"\n$HOME `x` \\ * ; & | ~ !", 'two  spaces', "'"];
  for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh']) {
    it(`args survive remote shell-quoting under ${shell}`, () => {
      if (!fs.existsSync(shell)) return;
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-q-'));
      fs.mkdirSync(path.join(home, '.lerna-remote/bin'), { recursive: true });
      const helper = path.join(home, '.lerna-remote/bin/lerna-claude');
      fs.writeFileSync(helper, '#!/bin/sh\nfor a in "$@"; do printf "%s\\0" "$a"; done\n', { mode: 0o755 });
      const a = sshArgs('box', 'inst', tricky, '/c');
      const remote = a.slice(a.indexOf('--') + 2).join(' ');
      const r = spawnSync(shell, ['-c', remote], { env: { HOME: home, PATH: '/usr/bin:/bin' } as Record<string, string> as NodeJS.ProcessEnv, encoding: 'utf8' });
      expect(r.status).toBe(0);
      expect(r.stdout.split('\0').slice(0, -1)).toEqual(['inst', ...tricky]);
    });
  }
});

describe('sshExecArgs', () => {
  it('sshExecArgs quotes every part and keeps ~ bare', () => {
    expect(sshExecArgs('wu@box:2222', 'id-1', 'runner', 'lessons/L1', ['/home/wu/my env'], '/h/.lerna/ssh')).toEqual([
      '-o', 'BatchMode=yes', '-o', 'ControlMaster=auto', '-o', 'ControlPath=/h/.lerna/ssh/%C', '-o', 'ControlPersist=10m',
      '-o', 'ServerAliveInterval=15', '--', 'ssh://wu@box:2222', '~/.lerna-remote/bin/lerna-claude', '--exec', "'id-1'", "'runner'", "'lessons/L1'", "'/home/wu/my env'",
    ]);
  });

  it('args survive the remote shell', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-q-'));
    fs.mkdirSync(path.join(home, '.lerna-remote/bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.lerna-remote/bin/lerna-claude'), '#!/bin/sh\nfor a in "$@"; do printf "%s\\0" "$a"; done\n', { mode: 0o755 });
    const args = ['add', "it's", '', '$HOME `x` ; |', 'torch>=2'];
    const a = sshExecArgs('box', 'inst', 'uv', '/abs dir', args, '/c');
    const r = spawnSync('/bin/sh', ['-c', a.slice(a.indexOf('--') + 2).join(' ')], { env: { HOME: home, PATH: '/usr/bin:/bin' } as Record<string, string> as NodeJS.ProcessEnv, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout.split('\0').slice(0, -1)).toEqual(['--exec', 'inst', 'uv', '/abs dir', ...args]);
  });

  it('SSH_MAX_CONCURRENT is 6', () => {
    expect(SSH_MAX_CONCURRENT).toBe(6);
  });
});

describe('localTransport', () => {
  it('is kind local, with no cap', () => {
    const t = localTransport('claude');
    expect(t.kind).toBe('local');
    expect(t.maxConcurrent).toBe(Infinity);
  });
});

async function collect(it: AsyncIterable<ClaudeEvent>) {
  const out: ClaudeEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe('runner concurrency cap', () => {
  beforeEach(() => {
    process.env.LERNA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-cap-'));
  });

  it('never has more than maxConcurrent children at once, and runs every queued call', async () => {
    let live = 0;
    let peak = 0;
    const t: Transport = {
      kind: 'ssh',
      maxConcurrent: 2,
      spawn(args) {
        const c = spawn(FAKE, args, { env: { ...process.env, FAKE_CLAUDE_MODE: 'slow' }, stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
        live++;
        peak = Math.max(peak, live);
        c.on('close', () => { live--; });
        return c;
      },
    };
    const runner = createCliRunner(t);
    const results = await Promise.all(Array.from({ length: 6 }, () => collect(runner.run({ prompt: 'hi', tools: 'none' }))));
    expect(peak).toBe(2);
    for (const ev of results) expect(ev.at(-1)).toMatchObject({ type: 'done' });
  });

  it('a queued call aborted before it starts never spawns', async () => {
    let spawned = 0;
    const t: Transport = {
      kind: 'ssh',
      maxConcurrent: 1,
      spawn(args) {
        spawned++;
        return spawn(FAKE, args, { env: { ...process.env, FAKE_CLAUDE_MODE: 'slow' }, stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
      },
    };
    const runner = createCliRunner(t);
    const ac = new AbortController();
    const first = collect(runner.run({ prompt: 'a', tools: 'none' }));
    const second = collect(runner.run({ prompt: 'b', tools: 'none' }, ac.signal));
    ac.abort();
    const [a, b] = await Promise.all([first, second]);
    expect(a.at(-1)).toMatchObject({ type: 'done' });
    expect(b).toEqual([expect.objectContaining({ type: 'error', error: 'failed' })]);
    expect(spawned).toBe(1);
  });
});

describe('settings', () => {
  it('validSshHost takes config names, user@host[:port], and refuses options and spaces', () => {
    for (const h of ['home', 'wu@home.lan', 'wu@home.lan:2222', 'ssh://wu@10.0.0.2:22', 'my_box-2']) expect(validSshHost(h)).toBe(true);
    for (const h of ['', '-oProxyCommand=x', 'a b', 'host;rm', "it's", 'a\nb']) expect(validSshHost(h)).toBe(false);
  });

  it('claudeConfig: ssh only with a host and an install id, else local', async () => {
    const { claudeConfig } = await import('@/lib/health');
    const get = (m: Record<string, string>) => (k: string) => m[k] ?? null;
    expect(claudeConfig(get({}))).toEqual({ transport: 'local', claudePath: null });
    expect(claudeConfig(get({ claude_transport: 'ssh', ssh_host: 'box', install_id: 'i' }))).toEqual({ transport: 'ssh', host: 'box', installId: 'i' });
    expect(claudeConfig(get({ claude_transport: 'ssh', install_id: 'i', claude_path: '/c' }))).toEqual({ transport: 'local', claudePath: '/c' });
  });
});

describe('sshControlDir', () => {
  it('is <home>/ssh, mode 0700', () => {
    const home = fs.mkdtempSync('/tmp/lh-');
    const dir = sshControlDir(home);
    expect(dir).toBe(path.join(home, 'ssh'));
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });
  it('falls back when only ssh\'s temp suffix (.XXXXXXXXXXXXXXXX) would push it over', () => {
    const home = '/tmp/' + 'y'.repeat(40); // <home>/ssh/%C fits in 100, plus the 17-char suffix doesn't
    expect(sshControlDir(home)).toBe(`/tmp/lerna-ssh-${process.getuid!()}`);
  });
  it('falls back to a short private /tmp folder when the socket path would be too long', () => {
    const dir = sshControlDir('/tmp/' + 'x'.repeat(80));
    expect(dir).toBe(`/tmp/lerna-ssh-${process.getuid!()}`);
    expect(Buffer.byteLength(`${dir}/${'0'.repeat(40)}.${'x'.repeat(16)}`)).toBeLessThan(104);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });
});
