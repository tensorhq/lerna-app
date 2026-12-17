import { describe, it, expect } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { createFakeRunner } from '@/lib/claude/runner';
import type { RunOpts } from '@/lib/claude/args';
import type { ClaudeEvent } from '@/lib/claude/stream';
import { NotFoundError, createLessonService, systemFor } from '@/lib/lesson/service';
import { PAPER_SYSTEM, TEACHER_SYSTEM, paperOutlineAgainPrompt, paperStartPrompt, foldersNote } from '@/lib/teacher/prompts';
import type { Paper } from '@/lib/types';

const paper: Paper = { id: '1706.03762v7', arxivId: '1706.03762', version: 7, title: 'Attention Is All You Need',
  authors: ['A B'], published: '2017-06-12', abstract: 'a', url: 'u', hasSource: true, pages: 2, fetchedAt: 1 , origin: 'arxiv', fileName: null};
const text = { source: 'SRC', pages: ['p'] };
const done = (t: string): ClaudeEvent[] => [{ type: 'session', sessionId: 's1' }, { type: 'text', delta: t }, { type: 'done', sessionId: 's1', text: t }];
const collect = async (it: AsyncIterable<ClaudeEvent>) => { for await (const _ of it) void _; };
const many = '```outline\n' + JSON.stringify(Array.from({ length: 11 }, (_, i) => `Step ${i}`)) + '\n```';

function setup(script: (n: number) => ClaudeEvent[], paperText: (id: string) => typeof text | null = () => text) {
  const repo = createRepo(openDb(':memory:'));
  repo.putPaper(paper);
  const calls: RunOpts[] = [];
  const runner = createFakeRunner((o) => { calls.push(o); return script(calls.length); });
  return { repo, calls, svc: createLessonService({ repo, runner, paperText }) };
}

describe('paper lessons', () => {
  it('startPaperLesson', async () => {
    const s = setup(() => done('Hi\n' + many));
    const { lesson, events } = s.svc.startPaperLesson(paper.id);
    expect(lesson.title).toBe(paper.title);
    await collect(events);
    expect(s.repo.lessonPaper(lesson.id)?.id).toBe(paper.id);
    const m = s.repo.listMessages(lesson.id)[0];
    expect(m.content).toBe('Read “Attention Is All You Need”');
    expect(m.sentContent).toBe(foldersNote([]) + paperStartPrompt(paper, text));
    expect(s.calls[0].appendSystemPrompt).toBe(PAPER_SYSTEM);
    expect(s.repo.getLesson(lesson.id)!.outline).toHaveLength(11);
    expect(systemFor(s.repo, lesson.id)).toBe(PAPER_SYSTEM);
  });
  it('cuts the title to 200 chars', () => {
    const s = setup(() => done('x'));
    s.repo.putPaper({ ...paper, id: 'long', title: 'T'.repeat(300) });
    expect(s.svc.startPaperLesson('long').lesson.title).toHaveLength(200);
  });
  it('missing text or paper is NotFound', () => {
    expect(() => setup(() => done('x'), () => null).svc.startPaperLesson(paper.id)).toThrow(NotFoundError);
    expect(() => setup(() => done('x')).svc.startPaperLesson('nope')).toThrow(NotFoundError);
  });
  it('sendTurn uses PAPER_SYSTEM and keeps 12 steps', async () => {
    const s = setup((n) => done(n === 1 ? 'no outline' : 'ok\n' + many));
    const { lesson, events } = s.svc.startPaperLesson(paper.id);
    await collect(events);
    await collect(s.svc.sendTurn(lesson.id, 'again'));
    expect(s.calls[1].appendSystemPrompt).toBe(PAPER_SYSTEM);
    expect(s.calls[1].prompt).toContain(paperOutlineAgainPrompt(paper));
    expect(s.repo.getLesson(lesson.id)!.outline).toHaveLength(11);
  });
  it('retry of a failed start rebuilds the paper prompt', async () => {
    const s = setup((n) => (n === 1 ? [{ type: 'error', message: 'x' } as ClaudeEvent] : done('ok\n' + many)));
    const { lesson, events } = s.svc.startPaperLesson(paper.id);
    await collect(events).catch(() => {});
    await collect(s.svc.sendTurn(lesson.id, '', { retry: true }));
    expect(s.calls[1].prompt).toContain('<paper');
    expect(s.calls[1].prompt).not.toContain('The student wants to learn:');
    expect(s.calls[1].appendSystemPrompt).toBe(PAPER_SYSTEM);
  });
  it('topic lessons keep TEACHER_SYSTEM', async () => {
    const s = setup(() => done('x'));
    const { lesson, events } = s.svc.startLesson('Rust');
    await collect(events);
    expect(s.calls[0].appendSystemPrompt).toBe(TEACHER_SYSTEM);
    expect(systemFor(s.repo, lesson.id)).toBe(TEACHER_SYSTEM);
  });
});
