import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import type { ClaudeRunner } from '@/lib/claude/runner';
import type { RunOpts } from '@/lib/claude/args';
import type { ClaudeEvent } from '@/lib/claude/stream';
import { createLessonService } from '@/lib/lesson/service';
import { createSideService } from '@/lib/side/service';
import { createNotesService } from '@/lib/notes/service';
import { foldersNote } from '@/lib/teacher/prompts';
import { PUT as putFolders } from '@/app/api/lessons/[id]/folders/route';
import { POST as startLessonRoute } from '@/app/api/lessons/route';
import { GET as getLesson } from '@/app/api/lessons/[id]/route';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });

let root: string;
let codeA: string;
let codeB: string;
let aFile: string;
beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-folders-')));
  codeA = path.join(root, 'code a');
  codeB = path.join(root, 'codeB');
  fs.mkdirSync(codeA);
  fs.mkdirSync(codeB);
  aFile = path.join(root, 'file.txt');
  fs.writeFileSync(aFile, 'x');
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const collect = async (it: AsyncIterable<ClaudeEvent>) => { const r: ClaudeEvent[] = []; for await (const e of it) r.push(e); return r; };
const doneEv = (text: string, sessionId = 'S'): ClaudeEvent[] => [{ type: 'session', sessionId }, { type: 'text', delta: text }, { type: 'done', sessionId, text }];
const OUTLINE = 'Hi\n```outline\n["One","Two"]\n```';

function recorder(script: (o: RunOpts, n: number) => ClaudeEvent[] = () => doneEv('ok'), delayMs = 0) {
  const calls: RunOpts[] = [];
  const runner: ClaudeRunner = {
    async *run(o) {
      const n = calls.push(o);
      if (delayMs) await sleep(delayMs);
      for (const e of script(o, n)) yield e;
    },
  };
  return { runner, calls };
}

const req = (body: unknown, method = 'PUT') => new Request('http://127.0.0.1:3000/x', {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe('repo: lesson folders', () => {
  it('add, list, set writable, remove', () => {
    const repo = createRepo(openDb(':memory:'));
    const l = repo.createLesson('L');
    expect(repo.listFolders(l.id)).toEqual([]);
    repo.addFolder(l.id, '/a');
    repo.addFolder(l.id, '/b', true);
    expect(repo.listFolders(l.id)).toEqual([{ path: '/a', writable: false }, { path: '/b', writable: true }]);
    repo.setWritable(l.id, '/a', true);
    expect(repo.listFolders(l.id)[0]).toEqual({ path: '/a', writable: true });
    repo.removeFolder(l.id, '/b');
    expect(repo.listFolders(l.id)).toEqual([{ path: '/a', writable: true }]);
  });

  it('stores changed files on teacher messages and side turns', () => {
    const repo = createRepo(openDb(':memory:'));
    const l = repo.createLesson('L');
    const m = repo.addMessage(l.id, 'teacher', 'x', undefined, null, ['/a/x.ts']);
    expect(m.changedFiles).toEqual(['/a/x.ts']);
    expect(repo.addMessage(l.id, 'teacher', 'y').changedFiles).toBeNull();
    const sq = repo.createSideQuestion(l.id, { messageId: m.id, exact: 'x', prefix: '', suffix: '' }, 'q');
    expect(repo.addSideTurn(sq.id, 'assistant', 'a', ['/a/y.ts']).changedFiles).toEqual(['/a/y.ts']);
    expect(repo.listSideTurns(sq.id)[0].changedFiles).toEqual(['/a/y.ts']);
  });
});

function routeSetup(delayMs = 0) {
  const repo = createRepo(openDb(':memory:'));
  const r = recorder(() => doneEv(OUTLINE), delayMs);
  const lessons = createLessonService({ repo, runner: r.runner });
  const side = createSideService({ repo, runner: r.runner });
  g.__lerna = { repo, lessons, side };
  return { repo, lessons, side, ...r };
}

describe('PUT /api/lessons/[id]/folders', () => {
  it('adds and removes; stores the real path; GET lesson lists them', async () => {
    const { repo } = routeSetup();
    const l = repo.createLesson('L');
    const via = path.join(codeA, '..', 'codeB');
    let res = await putFolders(req({ folders: [{ path: codeA, writable: false }, { path: via, writable: true }] }), ctx(l.id));
    expect(res.status).toBe(200);
    expect((await res.json()).folders).toEqual([{ path: codeA, writable: false, unavailable: false }, { path: codeB, writable: true, unavailable: false }]);
    expect(repo.listFolders(l.id)).toEqual([{ path: codeA, writable: false }, { path: codeB, writable: true }]);
    expect((await (await getLesson(new Request('http://127.0.0.1:3000/x'), ctx(l.id))).json()).folders).toHaveLength(2);
    res = await putFolders(req({ folders: [{ path: codeB, writable: false }] }), ctx(l.id));
    expect(res.status).toBe(200);
    expect(repo.listFolders(l.id)).toEqual([{ path: codeB, writable: false }]);
  });

  it('keeps the repo\'s locked folder read-only when the list is saved without it or with it writable', async () => {
    const { repo } = routeSetup();
    const l = repo.createLesson('L');
    const clone = { id: 'o__r@0123456789ab', machine: 'local', owner: 'o', name: 'r', ref: null, sha: 'x', subpath: '', dir: codeA,
      description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
    repo.putRepo(clone);
    repo.setLessonRepo(l.id, clone);
    let res = await putFolders(req({ folders: [{ path: codeB, writable: false }] }), ctx(l.id));
    expect(res.status).toBe(200);
    expect((await res.json()).folders).toEqual([
      { path: codeA, writable: false, locked: true, unavailable: false }, { path: codeB, writable: false, unavailable: false }]);
    res = await putFolders(req({ folders: [{ path: codeA, writable: true }] }), ctx(l.id));
    expect((await res.json()).folders).toEqual([{ path: codeA, writable: false, locked: true, unavailable: false }]);
  });

  it('rejects a relative path, a missing path, a file, / and the home folder (400); nothing stored', async () => {
    const { repo } = routeSetup();
    const l = repo.createLesson('L');
    for (const p of ['code', './x', path.join(root, 'missing'), aFile, '/', os.homedir(), '']) {
      const res = await putFolders(req({ folders: [{ path: codeA, writable: false }, { path: p, writable: false }] }), ctx(l.id));
      expect(res.status, p).toBe(400);
      expect(typeof (await res.json()).error).toBe('string');
    }
    const home = await putFolders(req({ folders: [{ path: os.homedir(), writable: false }] }), ctx(l.id));
    expect((await home.json()).error).toBe('Pick a project folder, not the whole disk or home folder');
    expect((await putFolders(req({ folders: 'x' }), ctx(l.id))).status).toBe(400);
    expect((await putFolders(req({ folders: [{ path: codeA }] }), ctx(l.id))).status).toBe(400);
    expect(repo.listFolders(l.id)).toEqual([]);
    expect((await putFolders(req({ folders: [] }), ctx('nope'))).status).toBe(404);
  });

  it('is refused (409) while a lesson turn or a side answer is running', async () => {
    const s = routeSetup(30);
    const { lesson, events } = s.lessons.startLesson('Rust');
    expect((await putFolders(req({ folders: [{ path: codeA, writable: false }] }), ctx(lesson.id))).status).toBe(409);
    await collect(events);
    const msg = s.repo.listMessages(lesson.id).at(-1)!;
    const { events: sev } = s.side.ask(lesson.id, { messageId: msg.id, exact: 'Hi', prefix: '', suffix: '' }, 'why?');
    expect((await putFolders(req({ folders: [{ path: codeA, writable: false }] }), ctx(lesson.id))).status).toBe(409);
    await collect(sev);
    expect((await putFolders(req({ folders: [{ path: codeA, writable: false }] }), ctx(lesson.id))).status).toBe(200);
  });

  it('a change clears the lesson and side sessions; an unchanged list keeps them', async () => {
    const { repo } = routeSetup();
    const l = repo.createLesson('L');
    const m = repo.addMessage(l.id, 'teacher', 'x');
    const sq = repo.createSideQuestion(l.id, { messageId: m.id, exact: 'x', prefix: '', suffix: '' }, 'q');
    repo.updateLesson(l.id, { claudeSessionId: 'LS' });
    repo.updateSideQuestion(sq.id, { claudeSessionId: 'SS', status: 'done' });
    await putFolders(req({ folders: [{ path: codeA, writable: false }] }), ctx(l.id));
    expect(repo.getLesson(l.id)!.claudeSessionId).toBeNull();
    expect(repo.listSideQuestions(l.id)[0].claudeSessionId).toBeNull();
    repo.updateLesson(l.id, { claudeSessionId: 'LS2' });
    await putFolders(req({ folders: [{ path: codeA, writable: false }] }), ctx(l.id));
    expect(repo.getLesson(l.id)!.claudeSessionId).toBe('LS2');
    await putFolders(req({ folders: [{ path: codeA, writable: true }] }), ctx(l.id));
    expect(repo.getLesson(l.id)!.claudeSessionId).toBeNull();
  });
});

describe('POST /api/lessons with folders', () => {
  it('validates folders before starting, and attaches them', async () => {
    const s = routeSetup();
    expect((await startLessonRoute(req({ topic: 'Rust', folders: [{ path: 'rel', writable: false }] }, 'POST'))).status).toBe(400);
    expect(s.calls).toHaveLength(0);
    const res = await startLessonRoute(req({ topic: 'Rust', folders: [{ path: codeA, writable: true }] }, 'POST'));
    expect(res.status).toBe(200);
    await res.text();
    const lesson = s.repo.listLessons()[0];
    expect(s.repo.listFolders(lesson.id)).toEqual([{ path: codeA, writable: true }]);
    expect(s.calls[0].readDirs).toEqual([codeA]);
    expect(s.calls[0].writeDirs).toEqual([codeA]);
  });
});

describe('who gets the folders', () => {
  function svcSetup(script: (o: RunOpts, n: number) => ClaudeEvent[] = (o) => doneEv(o.prompt.includes('outline') && o.tools === 'web' ? OUTLINE : 'reply')) {
    const repo = createRepo(openDb(':memory:'));
    const r = recorder(script);
    const lessons = createLessonService({ repo, runner: r.runner });
    const side = createSideService({ repo, runner: r.runner });
    const notes = createNotesService({ repo, runner: r.runner, debounceMs: 0 });
    return { repo, lessons, side, notes, ...r };
  }

  it('start, turns, side asks and follow-ups pass readDirs/writeDirs and the folders note; notes and gists do not', async () => {
    const s = svcSetup();
    const { lesson, events } = s.lessons.startLesson('Rust', undefined, [{ path: codeA, writable: false }, { path: codeB, writable: true }]);
    await collect(events);
    await collect(s.lessons.sendTurn(lesson.id, 'go on'));
    const teacher = s.repo.listMessages(lesson.id).filter((m) => m.role === 'teacher').at(-1)!;
    const { sideQuestion, events: sev } = s.side.ask(lesson.id, { messageId: teacher.id, exact: 'reply', prefix: '', suffix: '' }, 'why?');
    await collect(sev);
    await collect(s.side.followUp(sideQuestion.id, 'more?'));
    await s.side.pendingGists();
    s.notes.request(lesson.id);
    await s.notes.settled();

    const web = s.calls.filter((c) => c.tools === 'web');
    const none = s.calls.filter((c) => c.tools === 'none');
    expect(web).toHaveLength(4); // start, turn, ask, follow-up
    expect(none.length).toBeGreaterThan(1); // gists and notes
    for (const c of web) {
      expect(c.readDirs).toEqual([codeA, codeB]);
      expect(c.writeDirs).toEqual([codeB]);
    }
    for (const c of none) {
      expect(c.readDirs).toBeUndefined();
      expect(c.writeDirs).toBeUndefined();
    }
    const note = foldersNote([{ path: codeA, writable: false }, { path: codeB, writable: true }]);
    expect(note).toContain(codeA);
    expect(note).toContain(codeB);
    expect(s.calls[1].prompt).toContain(note);
    expect(s.repo.listMessages(lesson.id).filter((m) => m.role === 'user').at(-1)!.sentContent).toContain(note);
  });

  it('a lesson without folders runs exactly as before (no readDirs, no note)', async () => {
    const s = svcSetup();
    const { lesson, events } = s.lessons.startLesson('Rust');
    await collect(events);
    await collect(s.lessons.sendTurn(lesson.id, 'go on'));
    for (const c of s.calls) {
      expect(c.readDirs).toBeUndefined();
      expect(c.writeDirs).toBeUndefined();
      expect(c.prompt).not.toContain('<code_folders>');
    }
  });

  it('changed files from the stream are stored on the reply and the side answer, not passed on as events', async () => {
    const s = svcSetup((o) => {
      const changes: ClaudeEvent[] = [{ type: 'file_changed', path: `${codeB}/a.ts` }, { type: 'file_changed', path: `${codeB}/a.ts` }, { type: 'file_changed', path: `${codeB}/b.ts` }];
      if (o.tools !== 'web') return doneEv('gist');
      const text = o.prompt.includes('The student wants to learn') ? OUTLINE : 'reply';
      return [{ type: 'session', sessionId: 'S' }, ...changes, { type: 'done', sessionId: 'S', text }];
    });
    const { lesson, events } = s.lessons.startLesson('Rust', undefined, [{ path: codeB, writable: true }]);
    await collect(events);
    const evs = await collect(s.lessons.sendTurn(lesson.id, 'edit it'));
    expect(evs.some((e) => e.type === 'file_changed')).toBe(false);
    const teacher = s.repo.listMessages(lesson.id).filter((m) => m.role === 'teacher');
    expect(teacher.at(-1)!.changedFiles).toEqual([`${codeB}/a.ts`, `${codeB}/b.ts`]);
    const { sideQuestion, events: sev } = s.side.ask(lesson.id, { messageId: teacher.at(-1)!.id, exact: 'reply', prefix: '', suffix: '' }, 'fix?');
    await collect(sev);
    expect(s.repo.listSideTurns(sideQuestion.id).at(-1)!.changedFiles).toEqual([`${codeB}/a.ts`, `${codeB}/b.ts`]);
    await s.side.pendingGists();
  });
});

describe('migration v4', () => {
  it('adds lesson_folders and changed_files columns', () => {
    const db = openDb(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(10);
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('lesson_folders')).toEqual(['lesson_id', 'path', 'writable', 'added_at', 'machine', 'locked']);
    expect(cols('messages')).toContain('changed_files');
    expect(cols('side_turns')).toContain('changed_files');
  });
});

describe('folder checks over SSH', () => {
  it('runs test -d with the path shell-quoted, returns the real path, refuses missing, / and home', async () => {
    const { checkRemoteFolder, checkFolders } = await import('@/lib/folders');
    const cmds: string[] = [];
    const fake = (out: string, code = 0) => async (_h: string, cmd: string) => { cmds.push(cmd); return { code, stdout: out, stderr: '' }; };
    expect(await checkRemoteFolder('box', "/srv/it's here", fake('Welcome banner\n/srv/real\n/home/me\n'))).toBe('/srv/real');
    expect(cmds[0]).toContain(`test -d '/srv/it'\\''s here'`);
    expect(cmds[0]).not.toMatch(/test -d \/srv/);
    await expect(checkRemoteFolder('box', '/nope', fake('LERNA-NO-DIR\n'))).rejects.toThrow(/No such folder on the server/);
    await expect(checkRemoteFolder('box', '/', fake('/\n/home/me\n'))).rejects.toThrow('Pick a project folder, not the whole disk or home folder');
    await expect(checkRemoteFolder('box', '/home/me', fake('/home/me\n/home/me\n'))).rejects.toThrow('Pick a project folder');
    await expect(checkRemoteFolder('box', 'rel/x', fake(''))).rejects.toThrow(/full path/);
    await expect(checkRemoteFolder('box', '/a(b)', fake('/a(b)\n/home/me\n'))).rejects.toThrow(/can't use a folder/);
    // ~/ is the server's home: expanded by its shell ("$HOME"), the rest still quoted.
    cmds.length = 0;
    expect(await checkRemoteFolder('box', "~/My Papers/it's", fake('/home/me/My Papers/it\'s\n/home/me\n'))).toBe("/home/me/My Papers/it's");
    expect(cmds[0]).toContain(`test -d "$HOME"/'My Papers/it'\\''s'`);
    await expect(checkRemoteFolder('box', '~', fake('/home/me\n/home/me\n'))).rejects.toThrow('Pick a project folder');
    await expect(checkRemoteFolder('box', '~other/x', fake(''))).rejects.toThrow(/full path/);
    const ssh = { transport: 'ssh' as const, host: 'box', installId: 'i' };
    expect(await checkFolders([{ path: '/x', writable: false }, { path: '/y', writable: true }], ssh, fake('/srv/same\n/home/me\n')))
      .toEqual([{ path: '/srv/same', writable: true }]);
  });
});

describe('folders that are too broad', () => {
  const TOO = 'Pick a project folder, not the whole disk or home folder';

  it('local: refuses the home folder, its parents and the whole disk (injected home)', async () => {
    const { checkLocalFolder } = await import('@/lib/folders');
    const users = path.join(root, 'Users');
    const home = path.join(users, 'me');
    const proj = path.join(home, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    expect(checkLocalFolder(proj, home)).toBe(proj);
    // ~ and ~/ are the home folder.
    expect(checkLocalFolder('~/proj', home)).toBe(proj);
    expect(() => checkLocalFolder('~', home)).toThrow(TOO);
    expect(() => checkLocalFolder('~other/proj', home)).toThrow(/full path/);
    for (const p of [home, users, root, '/', path.join(home, '..', 'me')]) expect(() => checkLocalFolder(p, home), p).toThrow(TOO);
    // A link to home is home.
    const link = path.join(root, 'home-link');
    fs.symlinkSync(home, link);
    expect(() => checkLocalFolder(link, home)).toThrow(TOO);
  });

  it.skipIf(process.platform !== 'darwin')('local (macOS): refuses the data volume and home by its /System/Volumes/Data path', async () => {
    const { checkLocalFolder } = await import('@/lib/folders');
    const home = os.homedir();
    for (const p of ['/System/Volumes/Data', '/System/Volumes', '/System', `/System/Volumes/Data${home}`, `/System/Volumes/Data${path.dirname(home)}`, '/Users']) {
      if (fs.existsSync(p)) expect(() => checkLocalFolder(p, home), p).toThrow(TOO);
    }
  });

  it('remote: refuses parents of home, the data volume and its parents, and home by its data-volume path', async () => {
    const { checkRemoteFolder } = await import('@/lib/folders');
    const fake = (real: string, home = '/Users/me') => async () => ({ code: 0, stdout: `${real}\n${home}\n`, stderr: '' });
    for (const real of ['/Users', '/System/Volumes/Data', '/System/Volumes', '/System', '/System/Volumes/Data/Users', '/System/Volumes/Data/Users/me']) {
      await expect(checkRemoteFolder('box', real, fake(real)), real).rejects.toThrow(TOO);
    }
    await expect(checkRemoteFolder('box', '/home', fake('/home', '/home/me'))).rejects.toThrow(TOO);
    expect(await checkRemoteFolder('box', '/Users/me/proj', fake('/Users/me/proj'))).toBe('/Users/me/proj');
    expect(await checkRemoteFolder('box', '/Users/other', fake('/Users/other'))).toBe('/Users/other');
    expect(await checkRemoteFolder('box', '/System/Volumes/Data/Users/me/p', fake('/System/Volumes/Data/Users/me/p'))).toBe('/System/Volumes/Data/Users/me/p');
  });
});

describe('folders after switching where Claude runs', () => {
  it('a folder is tagged with the machine it was checked on; only usable ones reach runs, the rest show unavailable', async () => {
    const repo = createRepo(openDb(':memory:'));
    const r = recorder(() => doneEv('reply'));
    const lessons = createLessonService({ repo, runner: r.runner });
    const gone = path.join(root, 'gone-later');
    fs.mkdirSync(gone);
    const l = repo.createLesson('L');
    repo.updateLesson(l.id, { outline: [{ id: 's1', title: 'One', done: false }], currentStep: 0 });
    repo.replaceFolders(l.id, [{ path: codeA, writable: false }, { path: gone, writable: true }]);
    fs.rmdirSync(gone);
    // Checked over SSH earlier, then the owner switched back to this computer.
    repo.setSetting('claude_transport', 'ssh');
    repo.setSetting('ssh_host', 'box');
    repo.setSetting('install_id', 'i');
    repo.addFolder(l.id, codeB, true);
    repo.setSetting('claude_transport', 'local');

    expect(repo.usableFolders(l.id)).toEqual([{ path: codeA, writable: false }]);
    expect([...repo.folderStatus(l.id)].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: codeA, writable: false, unavailable: false },
      { path: codeB, writable: true, unavailable: true },
      { path: gone, writable: true, unavailable: true },
    ]);
    await collect(lessons.sendTurn(l.id, 'go on'));
    expect(r.calls[0].readDirs).toEqual([codeA]);
    expect(r.calls[0].writeDirs).toBeUndefined();
    expect(r.calls[0].prompt).not.toContain(codeB);

    // Back on the SSH host: only the folder checked there is usable (no per-run SSH check).
    repo.setSetting('claude_transport', 'ssh');
    expect(repo.usableFolders(l.id)).toEqual([{ path: codeB, writable: true }]);
  });

  it('saving the list again re-checks it on the current machine and re-tags it', async () => {
    const { repo } = routeSetup();
    const l = repo.createLesson('L');
    repo.setSetting('claude_transport', 'ssh');
    repo.setSetting('ssh_host', 'box');
    repo.setSetting('install_id', 'i');
    repo.addFolder(l.id, codeA, false);
    repo.setSetting('claude_transport', 'local');
    expect(repo.usableFolders(l.id)).toEqual([]);
    const res = await putFolders(req({ folders: [{ path: codeA, writable: false }] }), ctx(l.id));
    expect((await res.json()).folders).toEqual([{ path: codeA, writable: false, unavailable: false }]);
    expect(repo.usableFolders(l.id)).toEqual([{ path: codeA, writable: false }]);
  });

  it('unavailable folders never block a save: remove one, toggle another, keep the rest as they were', async () => {
    const { repo } = routeSetup();
    const l = repo.createLesson('L');
    const gone1 = path.join(root, 'gone-1');
    const gone2 = path.join(root, 'gone-2');
    fs.mkdirSync(gone1);
    fs.mkdirSync(gone2);
    repo.replaceFolders(l.id, [{ path: codeA, writable: false }, { path: gone1, writable: false }, { path: gone2, writable: true }]);
    fs.rmdirSync(gone1);
    fs.rmdirSync(gone2);
    // And one checked over SSH, unavailable here.
    repo.setSetting('claude_transport', 'ssh');
    repo.setSetting('ssh_host', 'box');
    repo.setSetting('install_id', 'i');
    repo.addFolder(l.id, '/srv/remote-only', false);
    repo.setSetting('claude_transport', 'local');

    // Remove one unavailable folder.
    let res = await putFolders(req({ folders: [{ path: codeA, writable: false }, { path: gone2, writable: true }, { path: '/srv/remote-only', writable: false }] }), ctx(l.id));
    expect(res.status).toBe(200);
    const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
    expect(((await res.json()).folders as { path: string }[]).sort(byPath)).toEqual([
      { path: codeA, writable: false, unavailable: false },
      { path: gone2, writable: true, unavailable: true },
      { path: '/srv/remote-only', writable: false, unavailable: true },
    ].sort(byPath));
    // Toggle editable on the available one.
    res = await putFolders(req({ folders: [{ path: codeA, writable: true }, { path: gone2, writable: true }, { path: '/srv/remote-only', writable: false }] }), ctx(l.id));
    expect(res.status).toBe(200);
    expect(repo.listFolders(l.id).sort(byPath)).toEqual([{ path: codeA, writable: true }, { path: gone2, writable: true }, { path: '/srv/remote-only', writable: false }].sort(byPath));
    // The SSH folder kept its machine: usable again over SSH.
    repo.setSetting('claude_transport', 'ssh');
    expect(repo.usableFolders(l.id)).toContainEqual({ path: '/srv/remote-only', writable: false });
    repo.setSetting('claude_transport', 'local');
    // A new folder that doesn't exist is still refused.
    res = await putFolders(req({ folders: [{ path: codeA, writable: true }, { path: path.join(root, 'never'), writable: false }] }), ctx(l.id));
    expect(res.status).toBe(400);
  });
});
