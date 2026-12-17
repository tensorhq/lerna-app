import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import type { ClaudeRunner } from '@/lib/claude/runner';
import { buildArgs, type RunOpts } from '@/lib/claude/args';
import type { ClaudeEvent, Denial } from '@/lib/claude/stream';
import { createLessonService, offerablePaths, refusedReadOffer } from '@/lib/lesson/service';
import { createSideService } from '@/lib/side/service';
import { createFilesService, type FilesService } from '@/lib/files/service';
import { localFilesHost } from '@/lib/files/host';
import type { Paper } from '@/lib/types';

const PDF = Buffer.from('%PDF-1.7\n...', 'latin1').toString('base64');
const OUTLINE = 'Hi\n```outline\n["One","Two"]\n```';
const doneEv = (text: string, sessionId = 'S'): ClaudeEvent[] => [{ type: 'session', sessionId }, { type: 'text', delta: text }, { type: 'done', sessionId, text }];
const collect = async (it: AsyncIterable<ClaudeEvent>) => { const r: ClaudeEvent[] = []; for await (const e of it) r.push(e); return r; };

function recorder(script: (o: RunOpts, n: number) => ClaudeEvent[] = () => doneEv('ok')) {
  const calls: RunOpts[] = [];
  const runner: ClaudeRunner = { async *run(o) { const n = calls.push(o); for (const e of script(o, n)) yield e; } };
  return { runner, calls };
}

let tmp: string;
let prev: string | undefined;
let repo: Repo;
let files: FilesService;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-lesson-files-')));
  prev = process.env.LERNA_HOME;
  process.env.LERNA_HOME = path.join(tmp, 'lerna');
  repo = createRepo(openDb(':memory:'));
  const local = localFilesHost();
  files = createFilesService({ repo, local, runHost: () => local, config: () => ({ transport: 'local', claudePath: null }), home: tmp });
});
afterEach(() => {
  if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const filesDir = (lessonId: string) => path.join(process.env.LERNA_HOME!, 'lessons', lessonId, 'files');

function lessons(runner: ClaudeRunner, over: { canOffer?: (d: Denial) => boolean } = {}) {
  return createLessonService({
    repo, runner,
    prepareFiles: (id) => files.prepare(id),
    takeNoteLine: (id) => files.takeNoteLine(id),
    paperDir: (id) => `/papers/${id}`,
    ...over,
  });
}
function sides(runner: ClaudeRunner) {
  return createSideService({ repo, runner, prepareFiles: (id) => files.prepare(id), paperDir: (id) => `/papers/${id}` });
}

/** A lesson that has had its start (outline + session S1). */
async function started(runner: ClaudeRunner) {
  const svc = lessons(runner);
  const { lesson, events } = svc.startLesson('topic');
  await collect(events);
  return { svc, lessonId: lesson.id };
}

describe('lesson turns and lesson files', () => {
  it('a turn after adding a file reads the files folder (never writable) and lists the files in the system prompt', async () => {
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : doneEv('ok', 'S2')));
    const { svc, lessonId } = await started(r.runner);
    const code = path.join(tmp, 'code');
    fs.mkdirSync(code);
    repo.addFolder(lessonId, code, true);
    await files.addUploads(lessonId, [{ name: 'a.pdf', data: PDF }]);
    await collect(svc.sendTurn(lessonId, 'hello'));
    const o = r.calls[1];
    expect(o.readDirs).toEqual([code, filesDir(lessonId)]);
    expect(o.writeDirs).toEqual([code]);
    expect(o.appendSystemPrompt).toContain('<lesson-files>');
    expect(o.appendSystemPrompt).toContain(path.join(filesDir(lessonId), 'a.pdf'));
  });

  it('the start runs prepare too; a lesson without files runs as before', async () => {
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : doneEv('ok', 'S2')));
    const { svc, lessonId } = await started(r.runner);
    await collect(svc.sendTurn(lessonId, 'hello'));
    for (const o of r.calls) {
      expect(o.readDirs).toBeUndefined();
      expect(o.appendSystemPrompt).not.toContain('<lesson-files>');
    }
    expect(r.calls[1].resume).toBe('S1');
  });

  it('a dropped session is not resumed: the turn rebuilds the history instead', async () => {
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : doneEv('ok', 'S2')));
    const { svc, lessonId } = await started(r.runner);
    await files.addUploads(lessonId, [{ name: 'a.pdf', data: PDF }]); // the files folder appears: sessions go
    await collect(svc.sendTurn(lessonId, 'hello'));
    expect(r.calls[1].resume).toBeUndefined();
    expect(r.calls[1].prompt).toContain('<prior_lesson>');
    expect(repo.getLesson(lessonId)!.claudeSessionId).toBe('S2');
  });

  it('the message shows "I added" once, the next turn has no line, and the notes are cleared', async () => {
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : doneEv('ok', 'S2')));
    const { svc, lessonId } = await started(r.runner);
    await files.addUploads(lessonId, [{ name: 'a.pdf', data: PDF }]);
    await collect(svc.sendTurn(lessonId, 'hello'));
    const msgs = repo.listMessages(lessonId);
    const user = msgs[msgs.length - 2];
    expect(user.content).toBe('I added: a.pdf.\n\nhello');
    expect(user.sentContent).toContain('I added: a.pdf.\n\nhello');
    expect(r.calls[1].prompt).toContain('I added: a.pdf.\n\nhello');
    expect(repo.fileNotes(lessonId)).toEqual([]);

    await collect(svc.sendTurn(lessonId, 'again'));
    expect(repo.listMessages(lessonId).at(-2)!.content).toBe('again');
    expect(r.calls[2].prompt).not.toContain('I added');
  });

  it('a retry resends the stored message with the line once', async () => {
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : n === 2 ? [{ type: 'error', error: 'failed', message: 'boom' }] : doneEv('ok', 'S2')));
    const { svc, lessonId } = await started(r.runner);
    await files.addUploads(lessonId, [{ name: 'a.pdf', data: PDF }]);
    await collect(svc.sendTurn(lessonId, 'hello'));
    await files.addUploads(lessonId, [{ name: 'b.pdf', data: PDF }]); // left for the next new turn
    await collect(svc.sendTurn(lessonId, '', { retry: true }));
    const msgs = repo.listMessages(lessonId);
    expect(msgs.filter((m) => m.role === 'user').at(-1)!.content).toBe('I added: a.pdf.\n\nhello');
    expect(r.calls[2].prompt.split('I added').length - 1).toBe(1);
    expect(r.calls[2].prompt).not.toContain('b.pdf.');
    expect(repo.fileNotes(lessonId).map((n) => n.name)).toEqual(['b.pdf']);
  });

  it('a file paper lesson reads its paper folder; an arXiv paper lesson does not', async () => {
    const base: Paper = { id: 'p1', arxivId: '', version: 0, title: 'My PDF', authors: [], published: '', abstract: '', url: '',
      hasSource: false, pages: 1, fetchedAt: 1, origin: 'file', fileName: 'my.pdf' };
    repo.putPaper(base);
    repo.putPaper({ ...base, id: 'p2', arxivId: '1', version: 1, origin: 'arxiv', fileName: null });
    const r = recorder((_, n) => doneEv(n % 2 ? OUTLINE : 'ok', `S${n}`));
    const svc = createLessonService({
      repo, runner: r.runner, paperText: () => ({ source: null, pages: ['p'] }),
      prepareFiles: (id) => files.prepare(id), paperDir: (id) => `/papers/${id}`,
    });
    const a = svc.startPaperLesson('p1');
    await collect(a.events);
    await collect(svc.sendTurn(a.lesson.id, 'q'));
    expect(r.calls[0].readDirs).toEqual(['/papers/p1']);
    expect(r.calls[1].readDirs).toEqual(['/papers/p1']);
    expect(r.calls[1].writeDirs).toBeUndefined();
    const b = svc.startPaperLesson('p2');
    await collect(b.events);
    expect(r.calls[2].readDirs).toBeUndefined();
  });
});

describe('end to end: allow → prepare → turn → claude args', () => {
  it("a file allowed by path is in the files folder, the system block and a path-scoped Read allow; a secret isn't", async () => {
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : doneEv('ok', 'S2')));
    const { svc, lessonId } = await started(r.runner);
    fs.writeFileSync(path.join(tmp, 'notes.md'), '# notes\n');
    fs.writeFileSync(path.join(tmp, '.netrc'), 'machine x password y');
    const added = await files.allow(lessonId, ['~/notes.md', '~/.netrc']);
    expect(added.errors).toEqual([{ path: '~/.netrc', error: "Lerna doesn't read secret files like this one: ~/.netrc" }]);
    expect(added.files.map((f) => f.name)).toEqual(['notes.md']);

    const dir = fs.realpathSync(filesDir(lessonId));
    const prepared = await files.prepare(lessonId);
    expect(prepared.readDir).toBe(dir);
    expect(prepared.system).toContain(`${dir}/notes.md (text, 8 bytes)`);
    expect(prepared.system).not.toContain('netrc');
    repo.markFilesStale(lessonId); // as if not prepared yet: the turn prepares again

    await collect(svc.sendTurn(lessonId, 'read my notes'));
    const o = r.calls[1];
    expect(o.appendSystemPrompt).toContain(`${dir}/notes.md`);
    expect(o.prompt).toContain('I added: notes.md.');
    const args = buildArgs(o);
    const allowed = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--add-dir'));
    expect(allowed).toContain(`Read(/${dir}/**)`);
    expect(allowed.some((a) => a.startsWith('Edit('))).toBe(false);
    expect(args[args.indexOf('--add-dir') + 1]).toBe(dir);
    expect(fs.readdirSync(dir)).toEqual(['notes.md']);
  });
});

describe('denied paths on the turn', () => {
  const reads = (paths: string[]): Denial[] => paths.map((p) => ({ tool: 'Read', path: p }));
  const withDenials = (paths: string[] | Denial[]): ClaudeEvent[] => [
    { type: 'session', sessionId: 'S2' }, { type: 'text', delta: 'ok' },
    { type: 'denied', denials: paths.map((p) => (typeof p === 'string' ? { tool: 'Read' as const, path: p } : p)) },
    { type: 'done', sessionId: 'S2', text: 'ok' },
  ];

  it('the final event carries the absolute, existing, non-secret paths, each once', async () => {
    const real = path.join(tmp, 'x.txt');
    fs.writeFileSync(real, 'x');
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : withDenials([real, 'rel/y.txt', real, path.join(tmp, '.env'), path.join(tmp, 'gone.txt')])));
    fs.writeFileSync(path.join(tmp, '.env'), 'K=1');
    const { svc, lessonId } = await started(r.runner);
    const ev = await collect(svc.sendTurn(lessonId, 'hello'));
    expect(ev.some((e) => e.type === 'denied')).toBe(false);
    expect(ev.at(-1)).toMatchObject({ type: 'done', denied: [real] });
  });

  it('several denied events are merged; none gives an empty list', async () => {
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : n === 2 ? [{ type: 'denied', denials: reads(['/a']) }, ...withDenials(['/b'])] : doneEv('ok', 'S3')));
    const svc = lessons(r.runner, { canOffer: () => true });
    const { lesson, events } = svc.startLesson('topic');
    await collect(events);
    expect((await collect(svc.sendTurn(lesson.id, 'hello'))).at(-1)).toMatchObject({ type: 'done', denied: ['/a', '/b'] });
    expect((await collect(svc.sendTurn(lesson.id, 'again'))).at(-1)).toMatchObject({ type: 'done', denied: [] });
  });
});

describe('refused reads already covered by lesson files', () => {
  it('drops a lesson file original and anything inside a folder or the files folder', async () => {
    const orig = path.join(tmp, 'notes.txt');
    fs.writeFileSync(orig, 'n');
    const link = path.join(tmp, 'link.txt');
    fs.symlinkSync(orig, link);
    const code = path.join(tmp, 'code2');
    fs.mkdirSync(code);
    const inCode = path.join(code, 'a.txt');
    fs.writeFileSync(inCode, 'a');
    const other = path.join(tmp, 'other.txt');
    fs.writeFileSync(other, 'o');
    let lessonId = '';
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : [
      { type: 'session', sessionId: 'S2' }, { type: 'text', delta: 'ok' },
      { type: 'denied', denials: [orig, link, inCode, path.join(filesDir(lessonId), 'a.pdf'), other].map((p) => ({ tool: 'Read' as const, path: p })) },
      { type: 'done', sessionId: 'S2', text: 'ok' },
    ]));
    const st = await started(r.runner);
    const { svc } = st;
    lessonId = st.lessonId;
    repo.addFolder(lessonId, code, false);
    await files.allow(lessonId, [orig]);
    fs.writeFileSync(path.join(filesDir(lessonId), 'a.pdf'), 'x');
    const ev = await collect(svc.sendTurn(lessonId, 'hello'));
    expect(ev.at(-1)).toMatchObject({ type: 'done', denied: [other] });
  });
});

describe('which refused reads are offered', () => {
  const denials = (): Denial[] => [
    { tool: 'Read', path: '/srv/notes.txt' }, { tool: 'Grep', path: '/srv/proj' }, { tool: 'Glob', path: '/srv/data' },
    { tool: 'Read', path: path.join(tmp, 'x.txt') }, { tool: 'Grep', path: path.join(tmp, 'gone') },
  ];
  it('over SSH, only Grep/Glob paths (folders Allow can attach on the server), never a Read', () => {
    expect(offerablePaths(denials(), refusedReadOffer(true))).toEqual(['/srv/proj', '/srv/data', path.join(tmp, 'gone')]);
  });
  it('locally, whatever exists on this Mac', () => {
    fs.writeFileSync(path.join(tmp, 'x.txt'), 'x');
    expect(offerablePaths(denials(), refusedReadOffer(false))).toEqual([path.join(tmp, 'x.txt')]);
  });
});

describe('side questions and lesson files', () => {
  it('ask and follow-up read the files folder and list the files, but leave the notes', async () => {
    const r = recorder((_, n) => (n === 1 ? doneEv(OUTLINE, 'S1') : doneEv('ans', `Q${n}`)));
    const { lessonId } = await started(r.runner);
    await files.addUploads(lessonId, [{ name: 'a.pdf', data: PDF }]);
    const side = sides(r.runner);
    const msg = repo.listMessages(lessonId).find((m) => m.role === 'teacher')!;
    const { sideQuestion, events } = side.ask(lessonId, { messageId: msg.id, exact: 'Hi', prefix: '', suffix: '' }, 'why?');
    await collect(events);
    await collect(side.followUp(sideQuestion.id, 'more'));
    await side.pendingGists();
    const runs = r.calls.filter((o) => o.tools === 'web').slice(1);
    expect(runs).toHaveLength(2);
    for (const o of runs) {
      expect(o.readDirs).toEqual([filesDir(lessonId)]);
      expect(o.writeDirs).toBeUndefined();
      expect(o.appendSystemPrompt).toContain('<lesson-files>');
      expect(o.prompt).not.toContain('I added');
    }
    // The session S1 was dropped when the files folder appeared: the ask doesn't fork it.
    expect(runs[0].resume).toBeUndefined();
    expect(runs[1].resume).toBeDefined(); // the follow-up resumes the ask's own session
    expect(repo.fileNotes(lessonId).map((n) => n.name)).toEqual(['a.pdf']);
  });
});
