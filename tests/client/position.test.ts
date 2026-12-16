// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { landOn, capturePosition, scrollTargetFor } from '@/lib/client/position';
import type { LessonView } from '@/lib/types';

const view = (o: Partial<LessonView> = {}): LessonView => ({
  messageId: null, offset: 0, mode: 'lesson', seenMessageId: null, paperPage: null, paperOffset: 0, repoPath: null, repoLine: null, updatedAt: 1, ...o,
});
const msgs = [
  { id: 'u1', role: 'user' as const },
  { id: 't1', role: 'teacher' as const },
  { id: 'u2', role: 'user' as const },
  { id: 't2', role: 'teacher' as const },
  { role: 'teacher' as const },
];

describe('landOn', () => {
  it('step param wins', () => {
    expect(landOn(view({ messageId: 't1', seenMessageId: 't1' }), msgs, 's3')).toEqual({ kind: 'step', stepId: 's3' });
  });
  it('first teacher reply after seen wins over saved position', () => {
    expect(landOn(view({ messageId: 't1', offset: 0.5, mode: 'notes', seenMessageId: 't1' }), msgs, null))
      .toEqual({ kind: 'message', messageId: 't2', offset: 0, mode: 'lesson' });
  });
  it('saved message and offset restore with mode', () => {
    expect(landOn(view({ messageId: 't1', offset: 0.4, mode: 'notes', seenMessageId: 't2' }), msgs, null))
      .toEqual({ kind: 'message', messageId: 't1', offset: 0.4, mode: 'notes' });
  });
  it('missing message falls back to top', () => {
    expect(landOn(view({ messageId: 'gone', offset: 0.4, mode: 'notes', seenMessageId: 't2' }), msgs, null))
      .toEqual({ kind: 'top', mode: 'notes' });
  });
  it('unknown seenMessageId does not jump', () => {
    expect(landOn(view({ messageId: 't1', offset: 0.2, seenMessageId: 'nope' }), msgs, null))
      .toEqual({ kind: 'message', messageId: 't1', offset: 0.2, mode: 'lesson' });
  });
  it('ignores messages without an id', () => {
    const m = [{ id: 't1', role: 'teacher' as const }, { role: 'teacher' as const }];
    expect(landOn(view({ seenMessageId: 't1' }), m, null)).toEqual({ kind: 'top', mode: 'lesson' });
  });
  it('no view → top, lesson mode', () => {
    expect(landOn(null, msgs, null)).toEqual({ kind: 'top', mode: 'lesson' });
  });
});

function stub(el: Element, top: number, height: number) {
  el.getBoundingClientRect = () =>
    ({ top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} }) as DOMRect;
}

describe('capturePosition', () => {
  it('picks the first element whose bottom is below the inset, with fraction', () => {
    document.body.innerHTML = '<div data-message-id="a"></div><div>x</div><div data-message-id="b"></div><div data-message-id="c"></div>';
    const [a, x, b, c] = Array.from(document.body.children);
    stub(a, -300, 340); stub(x, 40, 10); stub(b, -20, 200); stub(c, 180, 100);
    expect(capturePosition(document, 60)).toEqual({ messageId: 'b', offset: 0.4 });
  });
  it('clamps and handles zero height; null when none', () => {
    document.body.innerHTML = '<div data-message-id="a"></div>';
    const a = document.body.children[0];
    stub(a, 100, 50);
    expect(capturePosition(document, 60)).toEqual({ messageId: 'a', offset: 0 });
    stub(a, 60, 0);
    expect(capturePosition(document, 60)).toBeNull();
    document.body.innerHTML = '';
    expect(capturePosition(document, 60)).toBeNull();
  });
});

describe('scrollTargetFor', () => {
  it('computes scrollY + top + offset*height - inset', () => {
    const el = document.createElement('div');
    stub(el, 100, 200);
    expect(scrollTargetFor(el, 0.5, 60, 1000)).toBe(1140);
    stub(el, -900, 100);
    expect(scrollTargetFor(el, 0, 60, 500)).toBe(0);
  });
});
