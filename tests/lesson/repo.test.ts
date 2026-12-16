import { describe, it, expect } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { createFakeRunner } from '@/lib/claude/runner';
import type { RunOpts } from '@/lib/claude/args';
import type { ClaudeEvent } from '@/lib/claude/stream';
import { createLessonService, systemFor } from '@/lib/lesson/service';
import { REPO_SYSTEM, TEACHER_SYSTEM, foldersNote, repoOutlineAgainPrompt, repoStartPrompt } from '@/lib/teacher/prompts';
import type { Repo } from '@/lib/types';

const gh: Repo = { id: 'acme__widget@0123456789ab', machine: 'local', owner: 'acme', name: 'widget', ref: null, sha: '0123456789ab',
  subpath: '', dir: '/clones/acme', description: 'd', language: 'Go', defaultBranch: 'main', sizeKb: 1, url: 'u', clonedAt: 1 };
const ctx = { files: ['README.md', 'main.go'], readme: 'Hi' };
const done = (t: string): ClaudeEvent[] => [{ type: 'session', sessionId: 's1' }, { type: 'text', delta: t }, { type: 'done', sessionId: 's1', text: t }];
const collect = async (it: AsyncIterable<ClaudeEvent>) => { for await (const _ of it) void _; };
const outline = '```outline\n' + JSON.stringify(['Overview: a', 'Follow a flow: b', 'Dig in: c']) + '\n```';

function setup(script: (n: number) => ClaudeEvent[]) {
  const repo = createRepo(openDb(':memory:'));
  repo.putRepo(gh);
  const calls: RunOpts[] = [];
  const runner = createFakeRunner((o) => { calls.push(o); return script(calls.length); });
  return { repo, calls, svc: createLessonService({ repo, runner }) };
}

describe('repo lessons', () => {
  it('startRepoLesson stores the repo and the locked folder, and runs with web tools and the clone dir', async () => {
    const s = setup(() => done('Hi\n' + outline));
    const { lesson, events } = s.svc.startRepoLesson(gh, ctx);
    expect(lesson.title).toBe('acme/widget');
    await collect(events);
    expect(s.repo.lessonRepo(lesson.id)).toMatchObject({ id: gh.id, available: true });
    expect(s.repo.listFolders(lesson.id).find((f) => f.path === gh.dir)).toMatchObject({ writable: false });
    const m = s.repo.listMessages(lesson.id)[0];
    expect(m.content).toBe('Read “acme/widget”');
    expect(m.sentContent).toBe(foldersNote([{ path: gh.dir, writable: false }]) + repoStartPrompt(gh, ctx.files, ctx.readme));
    expect(s.calls[0]).toMatchObject({ tools: 'web', appendSystemPrompt: REPO_SYSTEM });
    expect(s.calls[0].readDirs).toEqual([gh.dir]);
    expect(s.calls[0].writeDirs).toBeUndefined();
    expect(s.repo.getLesson(lesson.id)!.outline).toHaveLength(3);
    expect(systemFor(s.repo, lesson.id)).toBe(REPO_SYSTEM);
  });
  it('a subpath shows in the title and message', () => {
    const s = setup(() => done('x'));
    const { lesson } = s.svc.startRepoLesson({ ...gh, subpath: 'pkg/core' }, ctx);
    expect(lesson.title).toBe('acme/widget/pkg/core');
    expect(s.repo.lessonRepo(lesson.id)!.subpath).toBe('pkg/core');
  });
  it('asks for the outline again with the repo prompt', async () => {
    const s = setup((n) => done(n === 1 ? 'no outline' : 'ok\n' + outline));
    const { lesson, events } = s.svc.startRepoLesson(gh, ctx);
    await collect(events);
    await collect(s.svc.sendTurn(lesson.id, 'again'));
    expect(s.calls[1].prompt).toContain(repoOutlineAgainPrompt(gh));
    expect(s.calls[1].appendSystemPrompt).toBe(REPO_SYSTEM);
    expect(s.repo.getLesson(lesson.id)!.outline).toHaveLength(3);
  });
  it('retry of a failed start resends the repo prompt', async () => {
    const s = setup((n) => (n === 1 ? [{ type: 'error', message: 'x' } as ClaudeEvent] : done('ok\n' + outline)));
    const { lesson, events } = s.svc.startRepoLesson(gh, ctx);
    await collect(events).catch(() => {});
    await collect(s.svc.sendTurn(lesson.id, '', { retry: true }));
    expect(s.calls[1].prompt).toContain('<repo id="acme__widget@0123456789ab"');
    expect(s.calls[1].prompt).not.toContain('The student wants to learn:');
    expect(s.repo.getLesson(lesson.id)!.outline).toHaveLength(3);
  });
  it('topic lessons keep TEACHER_SYSTEM', async () => {
    const s = setup(() => done('x'));
    const { lesson, events } = s.svc.startLesson('Rust');
    await collect(events);
    expect(systemFor(s.repo, lesson.id)).toBe(TEACHER_SYSTEM);
  });
});
