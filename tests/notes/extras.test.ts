import { describe, it, expect, vi, afterEach } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo, type Repo } from '@/lib/db/repo';
import type { ClaudeRunner } from '@/lib/claude/runner';
import type { RunOpts } from '@/lib/claude/args';
import type { ClaudeEvent } from '@/lib/claude/stream';
import { createNotesService } from '@/lib/notes/service';
import { extrasPrompt, parseExtras } from '@/lib/notes/prompts';
import { firstMessageOfStep } from '@/lib/notes/segments';
import { GET as getChapters } from '@/app/api/books/[bid]/chapters/route';
import type { SideMaterial } from '@/lib/notes/material';
import type { Message, OutlineStep } from '@/lib/types';
import type { NotesSection } from '@/lib/notes/sections';
import { bookPollDelay, type Chapter } from '@/components/useBook';

afterEach(() => vi.restoreAllMocks());

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });

const isExtras = (o: RunOpts) => o.prompt.startsWith('You write the end matter');
const EXTRAS_OUT = '<key_ideas>\n- Alpha matters.\n</key_ideas>\n<review>\n1. Why beta?\n</review>';

function setup(script?: (o: RunOpts, n: number) => ClaudeEvent[]) {
  const repo = createRepo(openDb(':memory:'));
  const calls: RunOpts[] = [];
  const stats = { inFlight: 0, max: 0 };
  const runner: ClaudeRunner = {
    async *run(o) {
      const n = calls.push(o);
      stats.inFlight++;
      stats.max = Math.max(stats.max, stats.inFlight);
      try {
        await new Promise((r) => setTimeout(r, 2));
        const def = isExtras(o) ? EXTRAS_OUT : `Notes ${n}`;
        for (const e of script?.(o, n) ?? [{ type: 'done', sessionId: 'N', text: def } as ClaudeEvent]) yield e;
      } finally {
        stats.inFlight--;
      }
    },
  };
  const notes = createNotesService({ repo, runner, debounceMs: 0 });
  return { repo, notes, calls, stats };
}

function seed(repo: Repo, outline: OutlineStep[]) {
  const l = repo.createLesson('Lesson L');
  repo.addMessage(l.id, 'user', 'topic');
  const t = repo.addMessage(l.id, 'teacher', 'alpha text beta text', undefined,
    [{ stepId: 'a', start: 0, end: 10 }, { stepId: 'b', start: 11, end: 20 }]);
  repo.updateLesson(l.id, { outline, currentStep: 1 });
  return { lessonId: l.id, teacherMsgId: t.id };
}
const ALL_DONE: OutlineStep[] = [{ id: 'a', title: 'Alpha', done: true }, { id: 'b', title: 'Beta', done: true }];
const HALF_DONE: OutlineStep[] = [{ id: 'a', title: 'Alpha', done: true }, { id: 'b', title: 'Beta', done: false }];

describe('extrasPrompt / parseExtras', () => {
  const sides: SideMaterial[] = [
    { id: 's1', anchorText: 'beta text', question: 'Why is beta slow?', thread: 'Student: why\nTeacher: because', gist: 'It copies.' },
    { id: 's2', anchorText: 'alpha', question: 'Is alpha a constant?', thread: '', gist: 'Yes.' },
  ];
  const p = extrasPrompt('Attention', [
    { title: 'Alpha', body: 'Alpha is first. {{side:s2}}', margins: { s2: 'Yes.' } },
    { title: 'Beta', body: 'Beta follows.', margins: {} },
  ], sides);

  it('contains every side question, the notes, and the only-given-material rule', () => {
    expect(p.startsWith('You write the end matter')).toBe(true);
    expect(p).toContain('"Attention"');
    for (const s of sides) { expect(p).toContain(s.question); expect(p).toContain(s.gist); }
    expect(p).toContain('Alpha is first.');
    expect(p).toContain('Beta follows.');
    expect(p).not.toContain('{{side:');
    expect(p).toMatch(/only the material below/i);
    expect(p).toMatch(/side questions/i);
    expect(p).toContain('<key_ideas>');
    expect(p).toContain('<review>');
  });

  it('says when there were no side questions', () => {
    expect(extrasPrompt('T', [{ title: 'A', body: 'b', margins: {} }], [])).toContain('(none)');
  });

  it('reads both parts and rejects output missing either', () => {
    expect(parseExtras(EXTRAS_OUT)).toEqual({ keyIdeas: '- Alpha matters.', review: '1. Why beta?', glance: '' });
    expect(parseExtras('<key_ideas>x</key_ideas>')).toBeNull();
    expect(parseExtras('<key_ideas> </key_ideas><review>q</review>')).toBeNull();
    expect(parseExtras('nothing')).toBeNull();
  });
});

describe('repo: chapter extras', () => {
  it('put/get with a generation check', () => {
    const repo = createRepo(openDb(':memory:'));
    const l = repo.createLesson('L');
    expect(repo.getExtras(l.id)).toBeNull();
    expect(repo.putExtras({ lessonId: l.id, keyIdeas: 'k', review: 'r', basedOn: 'h1' }, 0)).toBe(true);
    expect(repo.getExtras(l.id)).toMatchObject({ lessonId: l.id, keyIdeas: 'k', review: 'r', basedOn: 'h1', generation: 1 });
    expect(repo.putExtras({ lessonId: l.id, keyIdeas: 'k2', review: 'r2', basedOn: 'h2' }, 0)).toBe(false);
    expect(repo.putExtras({ lessonId: l.id, keyIdeas: 'k2', review: 'r2', basedOn: 'h2' }, 1)).toBe(true);
    expect(repo.getExtras(l.id)).toMatchObject({ keyIdeas: 'k2', generation: 2 });
  });
});

describe('notes service: chapter extras', () => {
  it('are produced on sonnet once every step is final, never alongside a notes run', async () => {
    const s = setup();
    const { lessonId } = seed(s.repo, ALL_DONE);
    s.notes.request(lessonId);
    await s.notes.settled();
    const extrasCalls = s.calls.filter(isExtras);
    expect(extrasCalls).toHaveLength(1);
    expect(extrasCalls[0]).toMatchObject({ tools: 'none', model: 'sonnet' });
    expect(extrasCalls[0].resume).toBeUndefined();
    expect(extrasCalls[0].appendSystemPrompt).toBeUndefined();
    expect(s.calls.at(-1)).toBe(extrasCalls[0]);
    expect(s.stats.max).toBe(1);
    expect(s.repo.getExtras(lessonId)).toMatchObject({ keyIdeas: '- Alpha matters.', review: '1. Why beta?', generation: 1 });
    expect(s.notes.extrasStale(lessonId)).toBe(false);
    expect(s.notes.extrasUpdating(lessonId)).toBe(false);
  });

  it('are not auto-requested while a step is not final, but requestExtras runs them', async () => {
    const s = setup();
    const { lessonId } = seed(s.repo, HALF_DONE);
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.calls.filter(isExtras)).toHaveLength(0);
    expect(s.notes.extrasStale(lessonId)).toBe(true);
    s.notes.requestExtras(lessonId);
    expect(s.notes.extrasUpdating(lessonId)).toBe(true);
    await s.notes.settled();
    expect(s.calls.filter(isExtras)).toHaveLength(1);
    expect(s.notes.extrasStale(lessonId)).toBe(false);
  });

  it('a lesson with no notes is never stale and requestExtras does nothing', async () => {
    const s = setup();
    const { lessonId } = seed(s.repo, HALF_DONE);
    expect(s.notes.extrasStale(lessonId)).toBe(false);
    s.notes.requestExtras(lessonId);
    await s.notes.settled();
    expect(s.calls).toHaveLength(0);
  });

  it('become stale when a note changes', async () => {
    const s = setup();
    const { lessonId } = seed(s.repo, ALL_DONE);
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.notes.extrasStale(lessonId)).toBe(false);
    const a = s.repo.getNotes(lessonId).find((n) => n.stepId === 'a')!;
    s.repo.putNote({ ...a, basedOn: 'other' }, a.generation);
    expect(s.notes.extrasStale(lessonId)).toBe(true);
  });

  it('the prompt contains every done side question of the lesson', async () => {
    const s = setup();
    const { lessonId, teacherMsgId } = seed(s.repo, ALL_DONE);
    const qs = ['why alpha?', 'why beta?'];
    for (const [i, q] of qs.entries()) {
      const sq = s.repo.createSideQuestion(lessonId, { messageId: teacherMsgId, exact: i ? 'beta text' : 'alpha text', prefix: '', suffix: '' }, q);
      s.repo.addSideTurn(sq.id, 'user', q);
      s.repo.updateSideQuestion(sq.id, { status: 'done', gist: `gist ${i}` });
    }
    s.repo.createSideQuestion(lessonId, { messageId: teacherMsgId, exact: 'beta', prefix: '', suffix: '' }, 'still answering?');
    s.notes.request(lessonId);
    await s.notes.settled();
    const p = s.calls.find(isExtras)!.prompt;
    for (const q of qs) expect(p).toContain(q);
    expect(p).not.toContain('still answering?');
  });

  it('a failure keeps the previous extras and leaves them stale', async () => {
    let fail = false;
    const s = setup((o, n) => (isExtras(o) && fail
      ? [{ type: 'error', error: 'failed', message: 'boom' }]
      : [{ type: 'done', sessionId: 'N', text: isExtras(o) ? EXTRAS_OUT : `Notes ${n}` }]));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { lessonId } = seed(s.repo, ALL_DONE);
    s.notes.request(lessonId);
    await s.notes.settled();
    const before = s.repo.getExtras(lessonId)!;
    const a = s.repo.getNotes(lessonId).find((n) => n.stepId === 'a')!;
    s.repo.putNote({ ...a, body: 'changed', basedOn: 'other' }, a.generation);
    fail = true;
    s.notes.requestExtras(lessonId);
    await s.notes.settled();
    expect(s.calls.filter(isExtras)).toHaveLength(2);
    expect(s.repo.getExtras(lessonId)).toEqual(before);
    expect(s.notes.extrasStale(lessonId)).toBe(true);
    expect(err).toHaveBeenCalled();
  });

  it('a failed hash is not retried right away; a later change is', async () => {
    const s = setup((o) => (isExtras(o)
      ? [{ type: 'done', sessionId: 'N', text: 'garbage' }]
      : [{ type: 'done', sessionId: 'N', text: 'Notes' }]));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { lessonId } = seed(s.repo, HALF_DONE);
    s.notes.request(lessonId);
    await s.notes.settled();
    s.notes.requestExtras(lessonId);
    await s.notes.settled();
    s.notes.requestExtras(lessonId);
    await s.notes.settled();
    expect(s.calls.filter(isExtras)).toHaveLength(1);
    const a = s.repo.getNotes(lessonId).find((n) => n.stepId === 'a')!;
    s.repo.putNote({ ...a, basedOn: 'other' }, a.generation);
    s.notes.requestExtras(lessonId);
    await s.notes.settled();
    expect(s.calls.filter(isExtras)).toHaveLength(2);
  });
});

describe('firstMessageOfStep', () => {
  const msg = (id: string, seq: number, segments: Message['segments'], role: Message['role'] = 'teacher'): Message =>
    ({ id, lessonId: 'L', seq, role, content: 'x', sentContent: null, segments, changedFiles: null, createdAt: 0 });
  it('finds the first teacher message with a segment for the step', () => {
    const ms = [
      msg('m3', 3, [{ stepId: 'b', start: 0, end: 1 }]),
      msg('u', 2, null, 'user'),
      msg('m1', 1, [{ stepId: 'a', start: 0, end: 1 }]),
      msg('m4', 4, [{ stepId: 'a', start: 0, end: 1 }, { stepId: 'b', start: 1, end: 1 }]),
    ];
    expect(firstMessageOfStep(ms, 'b')).toBe('m3');
    expect(firstMessageOfStep(ms, 'a')).toBe('m1');
    expect(firstMessageOfStep(ms, 'zz')).toBeNull();
  });
});

describe('notes service: paper lessons', () => {
  const PAPER = { id: '1706.03762v7', arxivId: '1706.03762', version: 7, title: 'Attention', authors: ['A B'], published: '2017-06-12',
    abstract: '', url: 'https://arxiv.org/abs/1706.03762v7', hasSource: false, pages: 3, fetchedAt: 1 , origin: 'arxiv' as const, fileName: null};
  const withGlance = (o: RunOpts, n: number): ClaudeEvent[] => [{ type: 'done', sessionId: 'N',
    text: isExtras(o) ? `<glance>**Problem:** p</glance>${EXTRAS_OUT}` : `Notes ${n}` }];

  it('writes paper-aware prompts and stores the glance', async () => {
    const s = setup(withGlance);
    const { lessonId } = seed(s.repo, ALL_DONE);
    s.repo.putPaper(PAPER);
    s.repo.setLessonPaper(lessonId, PAPER.id);
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.calls.filter((o) => !isExtras(o)).every((o) => o.prompt.includes('research paper'))).toBe(true);
    expect(s.calls.filter(isExtras)[0].prompt).toContain('<glance>');
    expect(s.repo.getExtras(lessonId)).toMatchObject({ glance: '**Problem:** p', keyIdeas: '- Alpha matters.' });
  });

  it('a paper lesson whose output lacks <glance> fails and stays stale', async () => {
    const s = setup();
    const { lessonId } = seed(s.repo, ALL_DONE);
    s.repo.putPaper(PAPER);
    s.repo.setLessonPaper(lessonId, PAPER.id);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.repo.getExtras(lessonId)).toBeNull();
    expect(s.notes.extrasStale(lessonId)).toBe(true);
  });

  it('a lesson without a paper stores an empty glance and a plain prompt', async () => {
    const s = setup();
    const { lessonId } = seed(s.repo, ALL_DONE);
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.repo.getExtras(lessonId)?.glance).toBe('');
    expect(s.calls.every((o) => !o.prompt.includes('research paper') && !o.prompt.includes('<glance>'))).toBe(true);
  });
});

describe('notes service: repo lessons', () => {
  const GH = { id: 'a__b@0123456789ab', machine: 'local', owner: 'a', name: 'b', ref: null, sha: '0123456789abcdef0123456789abcdef01234567', subpath: '', dir: '/d',
    description: '', language: null, defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
  const withGlance = (o: RunOpts, n: number): ClaudeEvent[] => [{ type: 'done', sessionId: 'N',
    text: isExtras(o) ? `<glance>**What it does:** w</glance>${EXTRAS_OUT}` : `Notes ${n}` }];

  it('writes repo-aware prompts and stores the glance', async () => {
    const s = setup(withGlance);
    const { lessonId } = seed(s.repo, ALL_DONE);
    s.repo.putRepo(GH);
    s.repo.setLessonRepo(lessonId, GH);
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.calls.filter((o) => !isExtras(o)).every((o) => o.prompt.includes('reads a code repository'))).toBe(true);
    expect(s.calls.filter(isExtras)[0].prompt).toContain('Codebase at a glance');
    expect(s.repo.getExtras(lessonId)).toMatchObject({ glance: '**What it does:** w', keyIdeas: '- Alpha matters.' });
  });

  it('a repo lesson whose output lacks <glance> fails and stays stale', async () => {
    const s = setup();
    const { lessonId } = seed(s.repo, ALL_DONE);
    s.repo.putRepo(GH);
    s.repo.setLessonRepo(lessonId, GH);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(s.repo.getExtras(lessonId)).toBeNull();
    expect(s.notes.extrasStale(lessonId)).toBe(true);
  });

  it('lessonRepoInfo gives the citation, the pinned-commit url and the glance; null for other lessons', async () => {
    const { lessonRepoInfo } = await import('@/lib/notes/lessonNotes');
    const s = setup(withGlance);
    const { lessonId } = seed(s.repo, ALL_DONE);
    expect(lessonRepoInfo(s.repo, lessonId)).toBeNull();
    s.repo.putRepo(GH);
    s.repo.setLessonRepo(lessonId, GH);
    expect(lessonRepoInfo(s.repo, lessonId)).toEqual({ citation: 'a/b at 0123456789ab',
      url: `https://github.com/a/b/tree/${GH.sha}`, glance: null });
    s.notes.request(lessonId);
    await s.notes.settled();
    expect(lessonRepoInfo(s.repo, lessonId)?.glance).toBe('**What it does:** w');
  });
});

describe('GET /api/books/[bid]/chapters', () => {
  const call = (bid: string) => getChapters(new Request('http://127.0.0.1/x'), { params: Promise.resolve({ bid }) });

  it('returns chapters in order with sections and extras, and requests stale extras of lessons with notes', async () => {
    const repo = createRepo(openDb(':memory:'));
    const book = repo.createBook('DL');
    const l1 = repo.createLesson('One', book.id);
    const l2 = repo.createLesson('Two', book.id);
    const l3 = repo.createLesson('Three', book.id);
    repo.reorderBook(book.id, [l2.id, l1.id, l3.id]);
    for (const l of [l1, l2, l3]) repo.updateLesson(l.id, { outline: [{ id: 'x', title: 'X', done: true }], currentStep: 1 });
    const sq1 = repo.createSideQuestion(l1.id, { messageId: 'm', exact: 'e', prefix: '', suffix: '' }, 'First?');
    const sq2 = repo.createSideQuestion(l1.id, { messageId: 'm', exact: 'e', prefix: '', suffix: '' }, 'Second?');
    repo.putNote({ lessonId: l1.id, stepId: 'x', body: `X {{side:${sq2.id}}}`, margins: { [sq2.id]: 'm' }, status: 'final', basedOn: 'h', generation: 1 }, 0);
    repo.putNote({ lessonId: l2.id, stepId: 'x', body: 'X2', margins: {}, status: 'final', basedOn: 'h', generation: 1 }, 0);
    repo.putExtras({ lessonId: l2.id, keyIdeas: 'K', review: 'R', basedOn: 'old' }, 0);
    const requested: string[] = [];
    g.__lerna = {
      repo,
      notes: {
        staleSteps: () => [], updating: () => [],
        extrasStale: (id: string) => id !== l3.id,
        extrasUpdating: (id: string) => id === l2.id,
        requestExtras: (id: string) => { requested.push(id); },
      },
    };
    const res = await call(book.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.book).toMatchObject({ id: book.id, title: 'DL' });
    expect(body.chapters.map((c: any) => c.title)).toEqual(['Two', 'One', 'Three']);
    const [c2, c1, c3] = body.chapters;
    expect(c2).toMatchObject({ lessonId: l2.id, extras: { keyIdeas: 'K', review: 'R' }, extrasStale: true, extrasUpdating: true });
    expect(c1.sections[0]).toMatchObject({ stepId: 'x', body: `X {{side:${sq2.id}}}` });
    expect(c1.extras).toBeNull();
    expect(c1.questions).toEqual({ [sq1.id]: 'First?', [sq2.id]: 'Second?' });
    expect(c1.numbers).toEqual({ [sq1.id]: 1, [sq2.id]: 2 });
    expect(c3.extrasStale).toBe(false);
    expect(requested.sort()).toEqual([l1.id, l2.id].sort());
  });

  it('404s for an unknown book', async () => {
    g.__lerna = { repo: createRepo(openDb(':memory:')), notes: {} };
    expect((await call('nope')).status).toBe(404);
  });
});

describe('bookPollDelay', () => {
  const sec = (over: Partial<NotesSection> = {}): NotesSection =>
    ({ stepId: 's', title: 'S', index: 0, done: true, body: 'b', margins: {}, status: 'final', stale: false, updating: false, ...over });
  const ch = (over: Partial<Chapter> = {}): Chapter =>
    ({ lessonId: 'l', title: 'L', sections: [sec()], questions: {}, numbers: {}, extras: null, extrasStale: false, extrasUpdating: false, ...over });
  it('polls fast while writing, slowly while stale, and stops when settled', () => {
    expect(bookPollDelay([ch({ extrasUpdating: true })], false)).toBe(2000);
    expect(bookPollDelay([ch({ sections: [sec({ updating: true })] })], false)).toBe(2000);
    expect(bookPollDelay([ch({ extrasStale: true })], false)).toBe(10_000);
    expect(bookPollDelay([ch({ extrasStale: true, sections: [sec({ body: null })] })], false)).toBeNull();
    expect(bookPollDelay([ch()], true)).toBe(5000);
    expect(bookPollDelay([ch()], false)).toBeNull();
  });
});
