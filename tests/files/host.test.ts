import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localFilesHost, sshFilesHost } from '@/lib/files/host';
import type { RemoteRun } from '@/lib/claude/remote/helper';

let tmp: string;
let prev: string | undefined;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-fh-'));
  prev = process.env.LERNA_HOME;
  process.env.LERNA_HOME = tmp;
});
afterEach(() => {
  if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('localFilesHost', () => {
  it('puts, checks and removes a file in the lesson folder', async () => {
    const h = localFilesHost();
    expect(h.machine).toBe('local');
    const dir = await h.dir('abc-1');
    expect(dir).toBe(fs.realpathSync(path.join(tmp, 'lessons', 'abc-1', 'files')));
    expect(await h.has('abc-1', 'a.txt')).toBe(false);
    await h.put('abc-1', 'a.txt', Buffer.from('one'));
    await h.put('abc-1', 'a.txt', Buffer.from('two'));
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('two');
    expect(fs.readdirSync(dir)).toEqual(['a.txt']);
    expect(await h.has('abc-1', 'a.txt')).toBe(true);
    await h.remove('abc-1', 'a.txt');
    expect(await h.has('abc-1', 'a.txt')).toBe(false);
    await h.remove('abc-1', 'a.txt');
  });

  it('lists entries (none when the folder is missing) and removes temp files', async () => {
    const h = localFilesHost();
    expect(await h.list('abc-2')).toEqual([]);
    expect(fs.existsSync(path.join(tmp, 'lessons', 'abc-2'))).toBe(false);
    await h.put('abc-2', 'a.txt', Buffer.from('a'));
    const d = await h.dir('abc-2');
    fs.writeFileSync(path.join(d, '.tmp-left'), 'x');
    expect((await h.list('abc-2')).sort()).toEqual(['.tmp-left', 'a.txt']);
    await h.removeTemps('abc-2');
    expect(await h.list('abc-2')).toEqual(['a.txt']);
  });

  it('rejects bad lesson ids and names', async () => {
    const h = localFilesHost();
    await expect(h.dir('../x')).rejects.toThrow();
    await expect(h.put('abc', '../a.txt', Buffer.from('x'))).rejects.toThrow();
    await expect(h.has('abc', 'a/b')).rejects.toThrow();
    await expect(h.remove('a b', 'a.txt')).rejects.toThrow();
  });
});

describe('sshFilesHost', () => {
  function fake(stdout = '/home/u/.lerna-remote/inst/lessons/L1/files\n', code = 0) {
    const calls: { host: string; cmd: string; stdin?: string; timeout?: number }[] = [];
    const run: RemoteRun = async (host, cmd, stdin, timeout) => {
      calls.push({ host, cmd, stdin, timeout });
      return { code, stdout, stderr: code ? 'boom\n' : '' };
    };
    return { calls, run };
  }

  it('resolves the dir, ignoring banner lines', async () => {
    const f = fake('Welcome\n/home/u/.lerna-remote/inst/lessons/L1/files\n');
    const h = sshFilesHost('box', 'inst', f.run);
    expect(h.machine).toBe('ssh:box');
    expect(await h.dir('L1')).toBe('/home/u/.lerna-remote/inst/lessons/L1/files');
    expect(f.calls[0].cmd).toContain('cd -P');
    expect(f.calls[0].cmd).toContain('pwd -P');
  });

  it('puts base64 on stdin with quoted paths', async () => {
    const f = fake();
    const h = sshFilesHost('box', 'inst', f.run);
    const bytes = Buffer.from([0, 1, 2, 250, 255]);
    await h.put('L1', "it's.txt", bytes);
    const c = f.calls[0];
    expect(c.stdin).toBe(bytes.toString('base64'));
    expect(c.cmd).toContain(`"$HOME"/.lerna-remote/'inst'/lessons/'L1'/files`);
    expect(c.cmd).toContain(`'it'\\''s.txt'`);
    expect(c.cmd).toContain('base64 -d >');
    expect(c.cmd).toContain('mv -f');
    expect(c.cmd).toContain('-eq 5 ] && mv -f');
    expect(c.timeout).toBe(120_000);
  });

  it('has and remove use short commands', async () => {
    const f = fake();
    const h = sshFilesHost('box', 'inst', f.run);
    expect(await h.has('L1', 'a.txt')).toBe(true);
    await h.remove('L1', 'a.txt');
    expect(f.calls[0].cmd).toContain('test -f');
    expect(f.calls[1].cmd).toContain('rm -f');
    const no = sshFilesHost('box', 'inst', fake('', 1).run);
    expect(await no.has('L1', 'a.txt')).toBe(false);
  });

  it('lists after the marker, ignoring a banner; removes temps with a quoted glob in the folder', async () => {
    const f = fake('Welcome\nLERNA-FILES-LIST\na.txt\n.tmp-1\r\n');
    const h = sshFilesHost('box', 'inst', f.run);
    expect(await h.list('L1')).toEqual(['a.txt', '.tmp-1']);
    expect(f.calls[0].cmd).toContain(`cd "$HOME"/.lerna-remote/'inst'/lessons/'L1'/files`);
    expect(f.calls[0].cmd).toContain('ls -A1');
    expect(await sshFilesHost('box', 'inst', fake('LERNA-FILES-LIST\n').run).list('L1')).toEqual([]);
    await h.removeTemps('L1');
    expect(f.calls[1].cmd).toBe(`rm -f "$HOME"/.lerna-remote/'inst'/lessons/'L1'/files/'.tmp-'*`);
    await expect(sshFilesHost('box', 'inst', fake('', 3).run).list('L1')).rejects.toThrow(/boom/);
    await expect(sshFilesHost('box', 'inst', fake('no marker\n').run).list('L1')).rejects.toThrow();
  });

  it('throws on failure, and on bad input before running', async () => {
    const bad = fake('', 3);
    const h = sshFilesHost('box', 'inst', bad.run);
    await expect(h.put('L1', 'a.txt', Buffer.from('x'))).rejects.toThrow(/boom/);
    await expect(h.remove('L1', 'a.txt')).rejects.toThrow(/boom/);
    const f = fake();
    const g = sshFilesHost('box', 'inst', f.run);
    await expect(g.put('L 1', 'a.txt', Buffer.from('x'))).rejects.toThrow();
    await expect(g.put('L1', '../a.txt', Buffer.from('x'))).rejects.toThrow();
    await expect(g.has('L1', 'a/b')).rejects.toThrow();
    expect(f.calls.length).toBe(0);
  });
});
