import { describe, it, expect } from 'vitest';
import { parseOutline, extractStepDone, newStepId } from '@/lib/teacher/outline';

describe('parseOutline', () => {
  it('parses a valid block and trims intro', () => {
    const r = parseOutline('Here is the plan.\n```outline\n["A","B","C"]\n```\n');
    expect(r).toEqual({ intro: 'Here is the plan.', steps: ['A', 'B', 'C'] });
  });
  it('returns null when block missing, unparsable or empty', () => {
    expect(parseOutline('no block')).toBeNull();
    expect(parseOutline('```outline\nnot json\n```')).toBeNull();
    expect(parseOutline('```outline\n[]\n```')).toBeNull();
  });
  it('truncates to 8 steps', () => {
    const steps = Array.from({ length: 12 }, (_, i) => `s${i}`);
    expect(parseOutline('```outline\n' + JSON.stringify(steps) + '\n```')!.steps).toHaveLength(8);
  });
});

describe('extractStepDone', () => {
  it('strips markers and returns 1-based numbers', () => {
    expect(extractStepDone('Good.<step-done n="2"/> Next.')).toEqual({ clean: 'Good. Next.', doneSteps: [2], markers: [{ n: 2, at: 5 }] });
  });
  it('returns [] with no marker', () => {
    expect(extractStepDone('hello')).toEqual({ clean: 'hello', doneSteps: [], markers: [] });
  });
  it('returns marker offsets into the clean text', () => {
    const r = extractStepDone('ab<step-done n="1"/>cd');
    expect(r.markers).toEqual([{ n: 1, at: 2 }]);
    expect(r.clean).toBe('abcd');
  });
  it('offsets account for earlier stripped markers', () => {
    expect(extractStepDone('a<step-done n="1"/>bc<step-done n="2"/>d').markers).toEqual([{ n: 1, at: 1 }, { n: 2, at: 3 }]);
  });
});

describe('newStepId', () => {
  it('returns short distinct ids', () => {
    const ids = Array.from({ length: 50 }, () => newStepId());
    expect(ids.every((id) => /^[A-Za-z0-9_-]{6,16}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(50);
  });
});
