import { describe, it, expect } from 'vitest';
import { buildStepMaterial, materialHash } from '@/lib/notes/material';
import type { Message, SideQuestion, SideTurn } from '@/lib/types';

const lesson = { outline: [{ id: 'a', title: 'Alpha', done: true }, { id: 'b', title: 'Beta', done: false }] };
const m = (id: string, seq: number, role: 'user' | 'teacher', content: string, segments: Message['segments'] = null): Message =>
  ({ id, lessonId: 'l', seq, role, content, sentContent: null, segments, changedFiles: null, createdAt: 0 });
const messages = [
  m('u0', 0, 'user', 'topic'),
  m('t1', 1, 'teacher', 'AAAA BBBB', [{ stepId: 'a', start: 0, end: 5 }, { stepId: 'b', start: 5, end: 9 }]),
  m('u1', 2, 'user', 'question one'),
  m('t2', 3, 'teacher', 'CCCC', [{ stepId: 'b', start: 0, end: 4 }]),
  m('u2', 4, 'user', 'after'),
];
const sq = (id: string, status: SideQuestion['status'], gist: string | null, exact = 'BBBB'): SideQuestion => ({ id, lessonId: 'l',
  anchor: { messageId: 't1', exact, prefix: '', suffix: '' }, question: 'why?', state: 'closed', status,
  claudeSessionId: null, gist, delivery: 'none', createdAt: 0, stepId: null });
const turns: Record<string, SideTurn[]> = { s1: [
  { id: 'x', sideQuestionId: 's1', seq: 0, role: 'user', content: 'why?', changedFiles: null },
  { id: 'y', sideQuestionId: 's1', seq: 1, role: 'assistant', content: 'because', changedFiles: null }] };

describe('buildStepMaterial', () => {
  it('gathers teacher slices, interleaved student turns and index', () => {
    const r = buildStepMaterial(lesson, messages, [], {}, 'b');
    expect(r.teacher).toEqual(['BBBB', 'CCCC']);
    expect(r.student).toEqual(['question one']);
    expect(r.index).toBe(1);
    expect(r.done).toBe(false);
  });
  it('excludes answering sides and includes a closed done pin with a gist', () => {
    const r = buildStepMaterial(lesson, messages, [sq('s1', 'done', 'G'), sq('s2', 'answering', null), sq('s3', 'done', '')], turns, 'b');
    expect(r.sides).toEqual([{ id: 's1', anchorText: 'BBBB', question: 'why?', thread: 'Student: why?\nTeacher: because', gist: 'G' }]);
  });
  it('only includes sides placed in this step', () => {
    expect(buildStepMaterial(lesson, messages, [sq('s1', 'done', 'G')], turns, 'a').sides).toEqual([]);
  });
});

describe('buildStepMaterial ranges', () => {
  it('excludes student turns before the step first teacher message', () => {
    const r = buildStepMaterial(lesson, messages, [], {}, 'a');
    expect(r.student).toEqual([]);
    const later = [...messages, m('t3', 5, 'teacher', 'DDDD', [{ stepId: 'c', start: 0, end: 4 }])];
    const lesson3 = { outline: [...lesson.outline, { id: 'c', title: 'Gamma', done: false }] };
    expect(buildStepMaterial(lesson3, later, [], {}, 'c').student).toEqual([]);
    const later2 = [...later, m('u3', 6, 'user', 'late'), m('t4', 7, 'teacher', 'EEEE', [{ stepId: 'c', start: 0, end: 4 }])];
    expect(buildStepMaterial(lesson3, later2, [], {}, 'c').student).toEqual(['late']);
  });
});

describe('materialHash', () => {
  it('is stable and changes with a gist', () => {
    const a = buildStepMaterial(lesson, messages, [sq('s1', 'done', 'G')], turns, 'b');
    const b = buildStepMaterial(lesson, messages, [sq('s1', 'done', 'G2')], turns, 'b');
    expect(materialHash(a)).toBe(materialHash(a));
    expect(materialHash(a)).not.toBe(materialHash(b));
  });
});

describe('paper links in material', () => {
  it('strips paper: links from teacher text and side threads', () => {
    const text = 'See [§3.1](paper:"we replace") and [Figure 2](paper:figure-2).';
    const msgs = [m('t1', 1, 'teacher', text, [{ stepId: 'a', start: 0, end: text.length }])];
    const side = { ...sq('s1', 'done', 'g', 'See'), anchor: { messageId: 't1', exact: 'See', prefix: '', suffix: '' } };
    const t = { s1: [{ id: 'x', sideQuestionId: 's1', seq: 0, role: 'assistant' as const, content: 'cf [Figure 2](paper:figure-2)', changedFiles: null }] };
    const r = buildStepMaterial(lesson, msgs, [side], t, 'a');
    expect(r.teacher).toEqual(['See §3.1 and Figure 2.']);
    expect(r.sides[0].thread).toBe('Teacher: cf Figure 2');
  });
  it('strips code: links from teacher text and side threads, including code-formatted link text', () => {
    const text = 'See [`parse()`](code:a.ts#L1) and [server.ts:4](code:src/server.ts#L4).';
    const msgs = [m('t1', 1, 'teacher', text, [{ stepId: 'a', start: 0, end: text.length }])];
    const side = { ...sq('s1', 'done', 'g', 'See'), anchor: { messageId: 't1', exact: 'See', prefix: '', suffix: '' } };
    const t = { s1: [{ id: 'x', sideQuestionId: 's1', seq: 0, role: 'assistant' as const, content: 'cf [`f`](code:b.ts)', changedFiles: null }] };
    const r = buildStepMaterial(lesson, msgs, [side], t, 'a');
    expect(r.teacher).toEqual(['See `parse()` and server.ts:4.']);
    expect(r.sides[0].thread).toBe('Teacher: cf `f`');
  });
  it('leaves topic material unchanged', () => {
    const r = buildStepMaterial(lesson, messages, [sq('s1', 'done', 'g')], turns, 'b');
    expect(r.teacher).toEqual(['BBBB', 'CCCC']);
    expect(r.sides[0].thread).toBe('Student: why?\nTeacher: because');
    expect(materialHash(r)).toBe('1f56fea2a7d598e6aa7688e6cb3a9a94d3f9c38e'); // hash computed with the pre-change material.ts
  });
});
