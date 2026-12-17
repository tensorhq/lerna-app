import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import { createFilesService } from '@/lib/files/service';
import { localFilesHost, type FilesHost } from '@/lib/files/host';
import { TOO_BROAD } from '@/lib/folders';
import { BusyError } from '@/lib/lesson/service';
import type { ClaudeConfig } from '@/lib/health';
import type { RemoteRun } from '@/lib/claude/remote/helper';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const GIF = Buffer.from('GIF89a....', 'latin1');
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1');
const PDF = Buffer.from('%PDF-1.7\n...', 'latin1');
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64');
const LOCAL: ClaudeConfig = { transport: 'local', claudePath: null };

/** A FilesHost standing in for the SSH server: files in memory, paths under /srv/files/<lesson>. */
function fakeServer(opts: { down?: boolean } = {}) {
  const store = new Map<string, Buffer>();
  const puts: string[] = [];
  const host: FilesHost & { store: Map<string, Buffer>; puts: string[]; down: boolean } = {
    machine: 'ssh:box',
    store,
    puts,
    down: !!opts.down,
    async dir(id) { if (host.down) throw new Error('unreachable'); return `/srv/files/${id}`; },
    async put(id, name, bytes) { if (host.down) throw new Error('unreachable'); puts.push(name); store.set(`${id}/${name}`, bytes); },
    async remove(id, name) { if (host.down) throw new Error('unreachable'); store.delete(`${id}/${name}`); },
    async has(id, name) { if (host.down) throw new Error('unreachable'); return store.has(`${id}/${name}`); },
    async list(id) {
      if (host.down) throw new Error('unreachable');
      return [...store.keys()].filter((k) => k.startsWith(`${id}/`)).map((k) => k.slice(id.length + 1));
    },
    async removeTemps(id) {
      if (host.down) throw new Error('unreachable');
      for (const k of [...store.keys()]) if (k.startsWith(`${id}/.tmp-`)) store.delete(k);
    },
  };
  return host;
}

/**
 * An ssh runner standing in for the server in needsAsking's one-command folder check: `dirs` are the
 * server's folders, `/home/u` its home. A login banner prints first.
 */
function dirsServer(dirs: string[], srvHome = '/home/u') {
  const cmds: string[] = [];
  const unquote = (q: string) => q.slice(1, -1).replace(/'\\''/g, "'");
  const run: RemoteRun = async (_host, cmd) => {
    cmds.push(cmd);
    const out = ['Welcome to box', 'LERNA-DIRS'];
    for (const m of cmd.matchAll(/test -d ("\$HOME"(?:\/'(?:[^']|'\\'')*')?|'(?:[^']|'\\'')*')/g)) {
      const arg = m[1];
      const p = arg.startsWith('"$HOME"') ? (arg === '"$HOME"' ? srvHome : `${srvHome}/${unquote(arg.slice('"$HOME"/'.length))}`) : unquote(arg);
      out.push(dirs.includes(p) ? 'y' : 'n');
    }
    if (cmd.includes('cd && pwd -P')) out.push(srvHome);
    return { code: 0, stdout: `${out.join('\n')}\n`, stderr: '' };
  };
  return { run, cmds };
}
const SSH: ClaudeConfig = { transport: 'ssh', host: 'box', installId: 'i' };
const SECRET = (name: string) => `Lerna doesn't read secret files like this one: ${name}`;

let tmp: string;
let home: string;
let prev: string | undefined;
let repo: Repo;
let lessonId: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-fs-')));
  home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  prev = process.env.LERNA_HOME;
  process.env.LERNA_HOME = path.join(tmp, 'lerna');
  repo = createRepo(openDb(':memory:'));
  lessonId = repo.createLesson('L').id;
});
afterEach(() => {
  if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function service(over: { runHost?: FilesHost; config?: ClaudeConfig; isBusy?: (id: string) => boolean; remoteRun?: RemoteRun } = {}) {
  const local = localFilesHost();
  return createFilesService({
    repo,
    local,
    runHost: () => over.runHost ?? local,
    config: () => over.config ?? LOCAL,
    home,
    isBusy: over.isBusy,
    remoteRun: over.remoteRun,
  });
}
const filesDir = () => path.join(process.env.LERNA_HOME!, 'lessons', lessonId, 'files');
const write = (rel: string, data: Buffer | string) => {
  const p = path.join(home, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
};

describe('addUploads', () => {
  it('adds uploads of each kind into the lesson folder', async () => {
    const s = service();
    const r = await s.addUploads(lessonId, [
      { name: 'a.png', data: b64(PNG) }, { name: 'b.jpg', data: b64(JPG) }, { name: 'c.gif', data: b64(GIF) },
      { name: 'd.webp', data: b64(WEBP) }, { name: 'e.pdf', data: b64(PDF) }, { name: 'f.md', data: b64('# hi\n') },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.files.map((f) => [f.name, f.kind])).toEqual([
      ['a.png', 'image'], ['b.jpg', 'image'], ['c.gif', 'image'], ['d.webp', 'image'], ['e.pdf', 'pdf'], ['f.md', 'text'],
    ]);
    const md = r.files.find((f) => f.name === 'f.md')!;
    expect(md).toMatchObject({ size: 5, sourcePath: null, machines: ['local'], sha256: crypto.createHash('sha256').update('# hi\n').digest('hex') });
    expect(fs.readFileSync(path.join(filesDir(), 'e.pdf'))).toEqual(PDF);
    expect(r.folders).toEqual([]);
  });

  it('refuses what it cannot take, with the exact reasons', async () => {
    const s = service();
    const big = Buffer.alloc(20 * 1024 * 1024 + 1, 0x61);
    const r = await s.addUploads(lessonId, [
      { name: 'big.txt', data: b64(big) },
      { name: 'x.docx', data: b64(Buffer.from([0x50, 0x4b, 3, 4, 0, 0])) },
      { name: 'fake.png', data: b64('not a png') },
      { name: 'ok.txt', data: b64('fine') },
    ]);
    expect(r.errors).toEqual([
      { path: 'big.txt', error: 'Too large (over 20 MB): big.txt' },
      { path: 'x.docx', error: "Lerna can't read this kind of file: x.docx" },
      { path: 'fake.png', error: "Lerna can't read this kind of file: fake.png" },
    ]);
    expect(r.files.map((f) => f.name)).toEqual(['ok.txt']);
    expect(fs.readdirSync(filesDir())).toEqual(['ok.txt']);
  });

  it("refuses a file that would take the lesson past 200 MB", async () => {
    const s = service();
    const chunk = Buffer.alloc(19 * 1024 * 1024, 0x61);
    for (let i = 0; i < 10; i++) expect((await s.addUploads(lessonId, [{ name: `p${i}.txt`, data: b64(chunk) }])).errors).toEqual([]);
    const r = await s.addUploads(lessonId, [{ name: 'last.txt', data: b64(Buffer.alloc(11 * 1024 * 1024, 0x61)) }]);
    expect(r.errors).toEqual([{ path: 'last.txt', error: "This lesson's files would pass 200 MB: last.txt" }]);
    expect(r.files).toHaveLength(10);
  }, 30_000);

  it('a second file with a taken name gets " (2)"', async () => {
    const s = service();
    await s.addUploads(lessonId, [{ name: 'A.pdf', data: b64(PDF) }]);
    const r = await s.addUploads(lessonId, [{ name: 'a.pdf', data: b64(PDF) }, { name: 'a.pdf', data: b64(PDF) }]);
    expect(r.files.map((f) => f.name)).toEqual(['A.pdf', 'a (2).pdf', 'a (3).pdf']);
    expect(fs.readdirSync(filesDir()).sort()).toEqual(['A.pdf', 'a (2).pdf', 'a (3).pdf']);
  });

  it('cleans names and refuses one with nothing left', async () => {
    const s = service();
    const r = await s.addUploads(lessonId, [{ name: '../../.notes.md', data: b64('x') }, { name: '...', data: b64('x') }]);
    expect(r.files.map((f) => f.name)).toEqual(['notes.md']);
    expect(r.errors).toEqual([{ path: '...', error: "Lerna can't read this kind of file: ..." }]);
  });

  it('refuses secret files (their cleaned copy would escape the Read denies)', async () => {
    const names = ['.env', '../../.env.local', '.netrc', '.npmrc', '.pgpass', 'aws-credentials.json', 'server.pem', 'id_ed25519.pub', 'prod.tfstate'];
    const r = await service().addUploads(lessonId, names.map((name) => ({ name, data: b64('K=1') })));
    expect(r.errors).toEqual(names.map((n) => ({ path: n, error: SECRET(path.posix.basename(n)) })));
    expect(r.files).toEqual([]);
    expect(fs.existsSync(filesDir()) ? fs.readdirSync(filesDir()) : []).toEqual([]);
  });

  it('also copies to the server when Claude runs there; a server that is down is left for prepare', async () => {
    const server = fakeServer();
    const r = await service({ runHost: server }).addUploads(lessonId, [{ name: 'a.txt', data: b64('hi') }]);
    expect(r.files[0].machines).toEqual(['local', 'ssh:box']);
    expect(server.store.get(`${lessonId}/a.txt`)?.toString()).toBe('hi');

    const down = fakeServer({ down: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r2 = await service({ runHost: down }).addUploads(lessonId, [{ name: 'b.txt', data: b64('yo') }]);
    expect(r2.errors).toEqual([]);
    expect(r2.files.find((f) => f.name === 'b.txt')!.machines).toEqual(['local']);
  });
});

describe('allow', () => {
  it('copies a file, keeping its real path as the source', async () => {
    const real = write('Papers/My Paper.pdf', PDF);
    fs.symlinkSync(real, path.join(home, 'link.pdf'));
    const s = service();
    const r = await s.allow(lessonId, ['~/link.pdf']);
    expect(r.errors).toEqual([]);
    expect(r.files).toMatchObject([{ name: 'My Paper.pdf', kind: 'pdf', sourcePath: real }]);
    expect(fs.readFileSync(path.join(filesDir(), 'My Paper.pdf'))).toEqual(PDF);
    expect(r.folders).toEqual([]);
  });

  it('attaches a folder read-only', async () => {
    const dir = path.join(home, 'proj');
    fs.mkdirSync(dir);
    const r = await service().allow(lessonId, ['~/proj']);
    expect(r.errors).toEqual([]);
    expect(r.files).toEqual([]);
    expect(r.folders).toEqual([{ path: dir, writable: false, unavailable: false }]);
  });

  it('keeps a folder already attached writable as it is', async () => {
    const dir = path.join(home, 'proj');
    fs.mkdirSync(dir);
    repo.addFolder(lessonId, dir, true);
    const r = await service().allow(lessonId, [dir]);
    expect(r.folders).toEqual([{ path: dir, writable: true, unavailable: false }]);
  });

  it('refuses the home folder with the folder message, and paths that are not there', async () => {
    const r = await service().allow(lessonId, [os.homedir(), '~/nope.txt']);
    expect(r.errors).toEqual([
      { path: os.homedir(), error: TOO_BROAD },
      { path: '~/nope.txt', error: 'No such file or folder: ~/nope.txt' },
    ]);
    expect(r.folders).toEqual([]);
  });

  it('refuses things that are neither files nor folders', async () => {
    const r = await service().allow(lessonId, ['/dev/null']);
    expect(r.errors).toEqual([{ path: '/dev/null', error: 'No such file or folder: /dev/null' }]);
    expect(r.files).toEqual([]);
  });

  it('refuses attaching a folder while a turn runs, but copies files', async () => {
    fs.mkdirSync(path.join(home, 'proj'));
    write('a.txt', 'hi');
    const s = service({ isBusy: () => true });
    expect((await s.allow(lessonId, ['~/a.txt'])).files.map((f) => f.name)).toEqual(['a.txt']);
    await expect(s.allow(lessonId, ['~/proj'])).rejects.toBeInstanceOf(BusyError);
    expect(repo.listFolders(lessonId)).toEqual([]);
  });

  it('refuses secret files and folders, by the path as written and by its real path', async () => {
    write('.netrc', 'machine x password y');
    write('.ssh/config', 'Host x');
    write('proj/.git/config', '[remote]');
    write('proj/.env', 'K=1');
    fs.symlinkSync(path.join(home, '.netrc'), path.join(home, 'innocent.txt'));
    const paths = ['~/.netrc', '~/.ssh/config', '~/.ssh', '~/proj/.git/config', '~/proj/.env', '~/innocent.txt'];
    const r = await service().allow(lessonId, paths);
    expect(r.errors).toEqual(paths.map((p) => ({ path: p, error: SECRET(p) })));
    expect(r.files).toEqual([]);
    expect(r.folders).toEqual([]);
  });

  it('with SSH, refuses a secret folder, and one whose real path on the server is secret', async () => {
    const run: RemoteRun = async () => ({ code: 0, stdout: '/home/u/.ssh\n/home/u\n', stderr: '' });
    const s = service({ runHost: fakeServer(), config: SSH, remoteRun: run });
    const r = await s.allow(lessonId, ['~/.aws', '~/keys']);
    expect(r.errors).toEqual([{ path: '~/.aws', error: SECRET('~/.aws') }, { path: '~/keys', error: SECRET('~/keys') }]);
    expect(repo.listFolders(lessonId)).toEqual([]);
  });

  it('with SSH, a path that is not a file on this Mac is checked as a folder on the server, keeping ~', async () => {
    const cmds: string[] = [];
    const run: RemoteRun = async (_host, cmd) => {
      cmds.push(cmd);
      return { code: 0, stdout: '/home/u/data\n/home/u\n', stderr: '' };
    };
    const cfg: ClaudeConfig = { transport: 'ssh', host: 'box', installId: 'i' };
    const r = await service({ runHost: fakeServer(), config: cfg, remoteRun: run }).allow(lessonId, ["'~/data'"]);
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).toContain(`"$HOME"/'data'`);
    expect(r.errors).toEqual([]);
    expect(repo.listFolders(lessonId)).toMatchObject([{ path: '/home/u/data', writable: false }]);
  });
});

describe('needsAsking', () => {
  it('finds existing paths, in Finder forms, that Lerna cannot read yet', async () => {
    write('My Paper.pdf', PDF);
    fs.mkdirSync(path.join(home, 'notes'));
    const s = service();
    const text = `see ${home.replace(/ /g, '\\ ')}/My\\ Paper.pdf and '~/notes' and ~/missing.txt and and/or 1/2`;
    expect(await s.needsAsking(lessonId, text)).toEqual([
      { path: `${home}/My\\ Paper.pdf`, kind: 'file' },
      { path: "'~/notes'", kind: 'folder' },
    ]);
    expect(await s.needsAsking(lessonId, `file://${encodeURI(home)}/My%20Paper.pdf`)).toEqual([
      { path: `file://${encodeURI(home)}/My%20Paper.pdf`, kind: 'file' },
    ]);
  });

  it('skips paths inside attached folders and files already added from that path', async () => {
    const dir = path.join(home, 'proj');
    write('proj/a.py', 'x');
    write('b.txt', 'b');
    write('c.txt', 'c');
    repo.addFolder(lessonId, dir, false);
    const s = service();
    await s.allow(lessonId, ['~/b.txt']);
    expect(await s.needsAsking(lessonId, '~/proj/a.py ~/proj ~/b.txt ~/c.txt')).toEqual([{ path: '~/c.txt', kind: 'file' }]);
  });

  it('never asks about secret paths, the home folder or a folder above it', async () => {
    write('.netrc', 'x');
    write('.ssh/config', 'x');
    write('proj/.env', 'x');
    write('ok.txt', 'x');
    fs.symlinkSync(path.join(home, '.netrc'), path.join(home, 'innocent.txt'));
    const text = `~/.netrc ~/.ssh ~/.ssh/config ~/proj/.env ~/innocent.txt ${home} ${path.dirname(home)} file:/// ~/ok.txt`;
    expect(await service().needsAsking(lessonId, text)).toEqual([{ path: '~/ok.txt', kind: 'file' }]);
  });

  it('with SSH, asks about the server folders that exist, checked in one ssh command', async () => {
    write('a.txt', 'a');
    repo.setSetting('claude_transport', 'ssh');
    repo.setSetting('ssh_host', 'box');
    repo.setSetting('install_id', 'i');
    repo.addFolder(lessonId, '/srv/data', false);
    const srv = dirsServer(['/srv/code/x', '/srv/data/y', "/srv/it's here"]);
    const s = service({ runHost: fakeServer(), config: SSH, remoteRun: srv.run });
    const text = `~/a.txt /srv/code/x /api/v1/users /srv/data/y "/srv/it's here" ~/.ssh`;
    expect(await s.needsAsking(lessonId, text)).toEqual([
      { path: '~/a.txt', kind: 'file' },
      { path: '/srv/code/x', kind: 'folder' },
      { path: `"/srv/it's here"`, kind: 'folder' },
    ]);
    expect(srv.cmds).toHaveLength(1);
    expect(srv.cmds[0]).toContain("test -d '/api/v1/users'");
    expect(srv.cmds[0]).toContain(`test -d '/srv/it'\\''s here'`);
    expect(srv.cmds[0]).not.toContain('.ssh');
  });

  it('with SSH, never asks about the server home or a folder above it', async () => {
    const srv = dirsServer(['/home/u', '/home', '/home/u/proj']);
    const s = service({ runHost: fakeServer(), config: SSH, remoteRun: srv.run });
    expect(await s.needsAsking(lessonId, '/home/u /home/x /home/u/proj')).toEqual([{ path: '/home/u/proj', kind: 'folder' }]);
  });

  it('with SSH and the server unreachable, asks only about files on this Mac (and logs)', async () => {
    write('a.txt', 'a');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const down: RemoteRun = async () => ({ code: 255, stdout: '', stderr: 'ssh: connect to host box: Connection refused' });
    const s = service({ runHost: fakeServer(), config: SSH, remoteRun: down });
    expect(await s.needsAsking(lessonId, '~/a.txt /srv/code/x')).toEqual([{ path: '~/a.txt', kind: 'file' }]);
    expect(err).toHaveBeenCalled();
    const thrown: RemoteRun = async () => { throw new Error('spawn ssh ENOENT'); };
    expect(await service({ runHost: fakeServer(), config: SSH, remoteRun: thrown }).needsAsking(lessonId, '/srv/code/x')).toEqual([]);
  });

  it('makes no ssh call when nothing needs checking on the server', async () => {
    write('a.txt', 'a');
    const srv = dirsServer([]);
    expect(await service({ runHost: fakeServer(), config: SSH, remoteRun: srv.run }).needsAsking(lessonId, 'see ~/a.txt')).toEqual([{ path: '~/a.txt', kind: 'file' }]);
    expect(srv.cmds).toEqual([]);
  });
});

describe('with SSH and a folder attached in the server home', () => {
  const sshSetup = () => {
    repo.setSetting('claude_transport', 'ssh');
    repo.setSetting('ssh_host', 'box');
    repo.setSetting('install_id', 'i');
    repo.addFolder(lessonId, '/home/u/proj', false);
    const server = fakeServer();
    server.dir = async (id) => `/home/u/.lerna-remote/i/lessons/${id}/files`;
    return server;
  };

  it('does not ask about ~/ paths inside it (the server home comes from the folder check)', async () => {
    const srv = dirsServer(['/home/u/proj/x', '/home/u/proj', '/home/u/other']);
    const s = service({ runHost: sshSetup(), config: SSH, remoteRun: srv.run });
    expect(await s.needsAsking(lessonId, '~/proj/x and ~/proj and ~/other')).toEqual([{ path: '~/other', kind: 'folder' }]);
    expect(srv.cmds).toHaveLength(1);
  });

  it('does not attach a folder inside it again', async () => {
    const server = sshSetup();
    const run: RemoteRun = async () => ({ code: 0, stdout: '/home/u/proj/x\n/home/u\n', stderr: '' });
    const s = service({ runHost: server, config: { transport: 'ssh', host: 'box', installId: 'i' }, remoteRun: run });
    repo.updateLesson(lessonId, { claudeSessionId: 'sess' });
    const r = await s.allow(lessonId, ['~/proj/x']);
    expect(r.errors).toEqual([]);
    expect(repo.listFolders(lessonId).map((f) => f.path)).toEqual(['/home/u/proj']);
    expect(repo.getLesson(lessonId)!.claudeSessionId).toBe('sess');
  });
});

describe('remove', () => {
  it('removes the Mac copy and the server copy; a server that is down only logs', async () => {
    const server = fakeServer();
    const s = service({ runHost: server });
    await s.addUploads(lessonId, [{ name: 'a.txt', data: b64('a') }, { name: 'b.txt', data: b64('b') }]);
    await s.remove(lessonId, 'a.txt');
    expect(fs.readdirSync(filesDir())).toEqual(['b.txt']);
    expect([...server.store.keys()]).toEqual([`${lessonId}/b.txt`]);
    server.down = true;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.remove(lessonId, 'b.txt');
    expect(err).toHaveBeenCalled();
    expect(fs.readdirSync(filesDir())).toEqual([]);
    expect(repo.listLessonFiles(lessonId)).toEqual([]);
  });
});

describe('prepare', () => {
  it('is empty for a lesson with no files', async () => {
    expect(await service().prepare(lessonId)).toEqual({ readDir: null, system: '', sessionsDropped: false });
  });

  it('lists the files on this Mac for local runs', async () => {
    const s = service();
    await s.addUploads(lessonId, [{ name: 'a.pdf', data: b64(PDF) }]);
    const dir = fs.realpathSync(filesDir());
    expect(await s.prepare(lessonId)).toEqual({
      readDir: dir,
      sessionsDropped: true,
      system: `\n\n<lesson-files>\nThe reader added these files to the lesson; read them when relevant:\n${dir}/a.pdf (pdf, ${PDF.length} bytes)\nWhen the reader names one of those original paths, read the copy listed here. If something the reader names isn't readable, say they can drop the file into the lesson or allow it when Lerna asks; never suggest commands such as /add-dir.\n</lesson-files>`,
    });
  });

  it('says where an allowed file came from', async () => {
    const real = write('Papers/My Paper.pdf', PDF);
    const s = service();
    await s.allow(lessonId, [real]);
    const dir = fs.realpathSync(filesDir());
    const out = await s.prepare(lessonId);
    expect(out.system).toContain(`${dir}/My Paper.pdf (pdf, ${PDF.length} bytes) \u2014 the reader's ${real}\n`);
    expect(out.system).toContain('read the copy listed here');
    expect(out.system).toContain('never suggest commands such as /add-dir');
  });

  it('prepare copies files missing on the run machine and lists their paths there', async () => {
    await service().addUploads(lessonId, [{ name: 'a.txt', data: b64('hello') }, { name: 'b.png', data: b64(PNG) }]);
    const server = fakeServer();
    const s = service({ runHost: server });
    const out = await s.prepare(lessonId);
    expect(server.store.get(`${lessonId}/a.txt`)?.toString()).toBe('hello');
    expect(server.store.get(`${lessonId}/b.png`)).toEqual(PNG);
    expect(out.readDir).toBe(`/srv/files/${lessonId}`);
    expect(out.system).toBe(`\n\n<lesson-files>\nThe reader added these files to the lesson; read them when relevant:\n`
      + `/srv/files/${lessonId}/a.txt (text, 5 bytes)\n/srv/files/${lessonId}/b.png (image, ${PNG.length} bytes)\nWhen the reader names one of those original paths, read the copy listed here. If something the reader names isn't readable, say they can drop the file into the lesson or allow it when Lerna asks; never suggest commands such as /add-dir.\n</lesson-files>`);
    expect(repo.listLessonFiles(lessonId).map((f) => f.machines)).toEqual([['local', 'ssh:box'], ['local', 'ssh:box']]);
    await s.prepare(lessonId);
    expect(server.puts).toEqual(['a.txt', 'b.png']);
  });

  it('removes server entries that are not lesson files before a run, never names Lerna would not write', async () => {
    const server = fakeServer();
    const s = service({ runHost: server });
    await s.addUploads(lessonId, [{ name: 'a.txt', data: b64('a') }, { name: 'b.txt', data: b64('b') }]);
    server.down = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.remove(lessonId, 'b.txt'); // the server copy stays behind
    server.down = false;
    server.store.set(`${lessonId}/.tmp-abc`, Buffer.from('partial'));
    server.store.set(`${lessonId}/bad\nname`, Buffer.from('?'));
    const removed: string[] = [];
    const remove = server.remove.bind(server);
    server.remove = async (id, name) => { removed.push(name); return remove(id, name); };
    const out = await s.prepare(lessonId);
    expect(removed).toEqual(['b.txt']);
    expect([...server.store.keys()].sort()).toEqual([`${lessonId}/a.txt`, `${lessonId}/bad\nname`]);
    expect(out.system).toContain(`/srv/files/${lessonId}/a.txt`);
    expect(out.system).not.toContain('b.txt');
  });

  it("copies again files the server's listing lacks, even when recorded as there (wiped, or another host)", async () => {
    const server = fakeServer();
    const s = service({ runHost: server });
    await s.addUploads(lessonId, [{ name: 'a.txt', data: b64('a') }, { name: 'b.txt', data: b64('b') }]);
    expect(repo.listLessonFiles(lessonId).map((f) => f.machines)).toEqual([['local', 'ssh:box'], ['local', 'ssh:box']]);
    server.store.clear(); // ~/.lerna-remote wiped
    server.puts.length = 0;
    const out = await s.prepare(lessonId);
    expect(server.puts).toEqual(['a.txt', 'b.txt']);
    expect(server.store.get(`${lessonId}/b.txt`)?.toString()).toBe('b');
    expect(out.system).toContain(`/srv/files/${lessonId}/a.txt`);
    expect(out.system).toContain(`/srv/files/${lessonId}/b.txt`);
    // A copy that is there but wasn't recorded as sent there may be stale: it is sent again.
    const other = fakeServer();
    other.machine = 'ssh:other';
    other.store.set(`${lessonId}/a.txt`, Buffer.from('old a'));
    await service({ runHost: other }).prepare(lessonId);
    expect(other.puts).toEqual(['a.txt', 'b.txt']);
    expect(other.store.get(`${lessonId}/a.txt`)?.toString()).toBe('a');
    expect(repo.listLessonFiles(lessonId).map((f) => f.machines)).toEqual([['local', 'ssh:box', 'ssh:other'], ['local', 'ssh:box', 'ssh:other']]);
  });

  it('a file replaced under the same name while the server was away is sent again, not read stale', async () => {
    const server = fakeServer();
    const s = service({ runHost: server });
    await s.addUploads(lessonId, [{ name: 'a.txt', data: b64('old') }]);
    expect(server.store.get(`${lessonId}/a.txt`)?.toString()).toBe('old');
    server.down = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.remove(lessonId, 'a.txt');
    await s.addUploads(lessonId, [{ name: 'a.txt', data: b64('new') }]);
    expect(server.store.get(`${lessonId}/a.txt`)?.toString()).toBe('old'); // the server missed both
    server.down = false;
    await s.prepare(lessonId);
    expect(server.store.get(`${lessonId}/a.txt`)?.toString()).toBe('new');
    expect(repo.listLessonFiles(lessonId)[0].machines).toEqual(['local', 'ssh:box']);
  });

  it("fails with a clear error when a file can't be copied to the server, rather than running without it", async () => {
    await service().addUploads(lessonId, [{ name: 'a.txt', data: b64('a') }]);
    const server = fakeServer();
    server.put = async () => { throw new Error('No space left on device'); };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(service({ runHost: server }).prepare(lessonId))
      .rejects.toThrow("Couldn't copy this lesson's files to the server: a.txt: No space left on device");
    expect(repo.listLessonFiles(lessonId)[0].machines).toEqual(['local']);
  });

  it('leaves the Mac folder alone for local runs', async () => {
    const s = service();
    await s.addUploads(lessonId, [{ name: 'a.txt', data: b64('a') }]);
    fs.writeFileSync(path.join(filesDir(), 'other.txt'), 'x');
    await s.prepare(lessonId);
    expect(fs.readdirSync(filesDir()).sort()).toEqual(['a.txt', 'other.txt']);
  });
});

describe('sessions', () => {
  const withSessions = () => {
    repo.updateLesson(lessonId, { claudeSessionId: 'sess' });
    const q = repo.createSideQuestion(lessonId, { messageId: 'm1', exact: 'e', prefix: 'p', suffix: 's' }, 'why?');
    repo.updateSideQuestion(q.id, { claudeSessionId: 'side' });
    return q.id;
  };
  const sessions = (qid: string) => [repo.getLesson(lessonId)!.claudeSessionId, repo.listSideQuestions(lessonId).find((q) => q.id === qid)!.claudeSessionId];

  it('are dropped by the prepare after the first file arrives and after the last one goes, not in between', async () => {
    const s = service();
    let qid = withSessions();
    await s.addUploads(lessonId, [{ name: 'a.txt', data: b64('a') }]);
    expect(sessions(qid)).toEqual(['sess', 'side']);
    expect((await s.prepare(lessonId)).sessionsDropped).toBe(true);
    expect(sessions(qid)).toEqual([null, null]);
    qid = withSessions();
    await s.addUploads(lessonId, [{ name: 'b.txt', data: b64('b') }]);
    await s.remove(lessonId, 'a.txt');
    expect((await s.prepare(lessonId)).sessionsDropped).toBe(false);
    expect(sessions(qid)).toEqual(['sess', 'side']);
    await s.remove(lessonId, 'b.txt');
    expect(sessions(qid)).toEqual(['sess', 'side']);
    expect(await s.prepare(lessonId)).toEqual({ readDir: null, system: '', sessionsDropped: true });
    expect(sessions(qid)).toEqual([null, null]);
  });

  it('a first file added while a turn runs only marks the lesson; the next prepare drops the sessions', async () => {
    const s = service({ isBusy: () => true });
    const qid = withSessions();
    await s.addUploads(lessonId, [{ name: 'a.txt', data: b64('a') }]);
    expect(sessions(qid)).toEqual(['sess', 'side']);
    expect(repo.takeFilesStale(lessonId)).toBe(true);
    repo.markFilesStale(lessonId);
    // The running turn ends and stores its session id; the drop still happens before the next run.
    repo.updateLesson(lessonId, { claudeSessionId: 'sess2' });
    expect((await s.prepare(lessonId)).sessionsDropped).toBe(true);
    expect(sessions(qid)).toEqual([null, null]);
    expect(repo.takeFilesStale(lessonId)).toBe(false);
  });

  it('are dropped when a folder is attached, not when it was already there', async () => {
    fs.mkdirSync(path.join(home, 'proj'));
    const s = service();
    let qid = withSessions();
    await s.allow(lessonId, ['~/proj']);
    expect(sessions(qid)).toEqual([null, null]);
    qid = withSessions();
    await s.allow(lessonId, ['~/proj']);
    expect(sessions(qid)).toEqual(['sess', 'side']);
  });
});

describe('takeNoteLine', () => {
  it('is null with nothing to tell', () => {
    expect(service().takeNoteLine(lessonId)).toBeNull();
  });

  it('combines added and removed, added first', async () => {
    const s = service();
    await s.addUploads(lessonId, [{ name: 'c.txt', data: b64('c') }]);
    repo.clearFileNotes(lessonId, repo.fileNotes(lessonId).at(-1)!.seq);
    await s.addUploads(lessonId, [{ name: 'a.pdf', data: b64(PDF) }, { name: 'b.png', data: b64(PNG) }]);
    await s.remove(lessonId, 'c.txt');
    const got = s.takeNoteLine(lessonId)!;
    expect(got.line).toBe('I added: a.pdf, b.png. I removed: c.txt.');
    expect(got.upTo).toBe(repo.fileNotes(lessonId).at(-1)!.seq);
    expect(repo.fileNotes(lessonId)).toHaveLength(3);
  });
});
