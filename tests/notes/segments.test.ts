import { describe, it, expect } from 'vitest';
import { segmentReply } from '@/lib/notes/segments';
import type { OutlineStep } from '@/lib/types';

const outline = (): OutlineStep[] => [{ id: 'a', title: 'A', done: false }, { id: 'b', title: 'B', done: false }];

describe('segmentReply', () => {
  it('assigns unmarked text to the current step and leaves the outline unchanged', () => {
    const o = outline();
    const r = segmentReply('abc', [], o, 0);
    expect(r.segments).toEqual([{ stepId: 'a', start: 0, end: 3 }]);
    expect(r.outline).toEqual(outline());
  });
  it('splits at a marker and marks the step done', () => {
    const r = segmentReply('xxyy', [{ n: 1, at: 2 }], outline(), 0);
    expect(r.segments).toEqual([{ stepId: 'a', start: 0, end: 2 }, { stepId: 'b', start: 2, end: 4 }]);
    expect(r.outline.map((s) => s.done)).toEqual([true, false]);
  });
  it('drops an empty trailing segment for a marker at the end', () => {
    const r = segmentReply('xx', [{ n: 1, at: 2 }], outline(), 0);
    expect(r.segments).toEqual([{ stepId: 'a', start: 0, end: 2 }]);
    expect(r.outline[0].done).toBe(true);
  });
  it('gives text to the last step when all steps are done', () => {
    const o = outline().map((s) => ({ ...s, done: true }));
    expect(segmentReply('abc', [], o, 2).segments).toEqual([{ stepId: 'b', start: 0, end: 3 }]);
  });
  it('ignores an out-of-range n', () => {
    const r = segmentReply('xxyy', [{ n: 9, at: 2 }, { n: 0, at: 1 }], outline(), 0);
    expect(r.segments).toEqual([{ stepId: 'a', start: 0, end: 4 }]);
    expect(r.outline).toEqual(outline());
  });
  it('returns no segments for an empty outline', () => {
    expect(segmentReply('abc', [], [], 0).segments).toEqual([]);
  });
  it('does not mutate the input outline', () => {
    const o = outline();
    segmentReply('xxyy', [{ n: 1, at: 2 }], o, 0);
    expect(o[0].done).toBe(false);
  });
});
