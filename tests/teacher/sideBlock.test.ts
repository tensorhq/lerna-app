import { describe, it, expect } from 'vitest';
import { buildSideBlock } from '@/lib/teacher/sideBlock';
import type { SideQuestion } from '@/lib/types';

const sq = (o: Partial<SideQuestion> = {}): SideQuestion => ({
  id: 'q1', lessonId: 'l', anchor: { messageId: 'm', exact: 'softmax', prefix: '', suffix: '' },
  question: 'what is it?', state: 'open', status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt: 0, stepId: null, ...o });

describe('buildSideBlock', () => {
  it('delivers a gist and marks gist', () => {
    const r = buildSideBlock([sq({ gist: 'a distribution', delivery: 'none' })]);
    expect(r.block).toBe('<side_questions>\nStudent asked about "softmax": what is it? → a distribution\n</side_questions>\n\n');
    expect(r.updates).toEqual([{ id: 'q1', delivery: 'gist', gist: 'a distribution' }]);
  });
  it('delivers question only when no gist and none', () => {
    const r = buildSideBlock([sq()]);
    expect(r.block).toContain('Student is asking on the side about "softmax": what is it? (being answered on the side — don\'t answer it here)');
    expect(r.updates).toEqual([{ id: 'q1', delivery: 'question_only' }]);
  });
  it('skips already question_only without gist, and already gist', () => {
    expect(buildSideBlock([sq({ delivery: 'question_only' }), sq({ id: 'q2', gist: 'g', delivery: 'gist' })])).toEqual({ block: '', updates: [] });
  });
  it('a follow-up with a new gist is re-delivered once', () => {
    const r = buildSideBlock([sq({ gist: 'new', delivery: 'question_only' })]);
    expect(r.updates).toEqual([{ id: 'q1', delivery: 'gist', gist: 'new' }]);
    expect(buildSideBlock([sq({ gist: 'new', delivery: 'gist' })]).block).toBe('');
  });
  it('skips failed side questions that have nothing to deliver, but still delivers a gist from before a failure', () => {
    expect(buildSideBlock([sq({ status: 'error' })])).toEqual({ block: '', updates: [] });
    expect(buildSideBlock([sq({ status: 'error', gist: 'g' })]).updates).toEqual([{ id: 'q1', delivery: 'gist', gist: 'g' }]);
  });
  it('collapsed and closed are still delivered', () => {
    const r = buildSideBlock([sq({ state: 'collapsed' }), sq({ id: 'q2', state: 'closed', gist: 'g' })]);
    expect(r.updates).toHaveLength(2);
  });
});

describe('buildSideBlock paper anchors', () => {
  const paperSq = (o: Partial<SideQuestion> = {}) => sq({ anchor: { kind: 'paper', paperId: 'p', page: 1, exact: 'softmax', prefix: '', suffix: '' }, ...o });
  it('labels the page', () => {
    expect(buildSideBlock([paperSq({ gist: 'a distribution' })]).block).toContain('Student asked about "softmax" (paper p.1): what is it? → a distribution');
    expect(buildSideBlock([paperSq()]).block).toContain('Student is asking on the side about "softmax" (paper p.1): what is it?');
  });
});
