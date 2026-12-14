import { describe, it, expect } from 'vitest';
import { stepOfSide } from '@/lib/notes/sides';
import type { Message, SideQuestion } from '@/lib/types';

const msg = (over: Partial<Message> = {}): Message => ({ id: 'm1', lessonId: 'l', seq: 1, role: 'teacher',
  content: 'AAAA BBBB', sentContent: null, segments: [{ stepId: 'a', start: 0, end: 5 }, { stepId: 'b', start: 5, end: 9 }],
  changedFiles: null, createdAt: 0, ...over });
const sq = (exact: string, prefix = '', suffix = ''): SideQuestion => ({ id: 's', lessonId: 'l',
  anchor: { messageId: 'm1', exact, prefix, suffix }, question: 'q', state: 'open', status: 'done',
  claudeSessionId: null, gist: 'g', delivery: 'none', createdAt: 0, stepId: null });

describe('stepOfSide', () => {
  it('returns the step of the segment containing the anchor', () => {
    expect(stepOfSide(sq('BBBB'), [msg()])).toBe('b');
  });
  it('falls back to the first segment when the text is gone', () => {
    expect(stepOfSide(sq('zzz'), [msg()])).toBe('a');
  });
  it('returns null for a legacy message', () => {
    expect(stepOfSide(sq('AAAA'), [msg({ segments: null })])).toBeNull();
  });
  it('uses prefix and suffix to pick among repeated occurrences', () => {
    const m = msg({ content: 'xx yy xx', segments: [{ stepId: 'a', start: 0, end: 5 }, { stepId: 'b', start: 5, end: 8 }] });
    expect(stepOfSide(sq('xx'), [m])).toBe('a');
    expect(stepOfSide(sq('xx', 'yy ', ''), [m])).toBe('b');
  });
  it('returns the stored stepId for a paper anchor', () => {
    const q = { ...sq('x'), anchor: { kind: 'paper' as const, paperId: 'p', page: 1, exact: 'x', prefix: '', suffix: '' }, stepId: 'b' };
    expect(stepOfSide(q, [])).toBe('b');
    expect(stepOfSide({ ...q, stepId: null }, [])).toBeNull();
  });
});
