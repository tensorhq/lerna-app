import { describe, it, expect } from 'vitest';
import { TEACHER_SYSTEM, lessonContext, sideQuestionPrompt } from '@/lib/teacher/prompts';
import type { Lesson } from '@/lib/types';

describe('prompts', () => {
  it('lessonContext numbers 1-based with done marks', () => {
    const l: Lesson = { id: 'l', title: 't', outline: [{ id: 'a', title: 'A', done: true }, { id: 'b', title: 'B', done: false }], currentStep: 1, claudeSessionId: null, createdAt: 0, updatedAt: 0, bookId: 'B', positionInBook: 0 };
    expect(lessonContext(l)).toBe('<outline>\n1. [x] A\n2. [ ] B\nCurrent step: 2\n</outline>\n\n');
  });
  it('system prompt carries the hard rule and marker', () => {
    expect(TEACHER_SYSTEM).toContain('<step-done n="K"/>');
    expect(TEACHER_SYSTEM).toContain('never change the lesson');
  });
  it('a side question never removes outline material, and deliberate steering is still followed', () => {
    expect(TEACHER_SYSTEM).not.toContain('do not cover that topic at all');
    expect(TEACHER_SYSTEM).toContain('when the outline reaches that material, teach it as planned');
    expect(TEACHER_SYSTEM).toContain('even onto a topic they also asked about on the side');
  });
  it('TEACHER_SYSTEM carries the CODE RUNS hard rule', () => {
    expect(TEACHER_SYSTEM).toContain('CODE RUNS');
    expect(TEACHER_SYSTEM).toContain('code runs must never change the lesson\'s direction, outline or current step');
  });
  it('side prompt names passage and scopes the answer', () => {
    const p = sideQuestionPrompt({ messageId: 'm', exact: 'softmax', prefix: '', suffix: '' }, 'why?');
    expect(p).toContain('«softmax»');
    expect(p).toContain('separate margin note');
  });
});
