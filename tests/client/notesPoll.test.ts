import { describe, it, expect } from 'vitest';
import { pollDelay } from '@/components/useNotes';
import type { NotesSection } from '@/lib/notes/sections';

const sec = (o: Partial<NotesSection> = {}): NotesSection => ({ stepId: 's', title: 'T', index: 0, done: false,
  body: null, margins: {}, status: null, stale: false, updating: false, ...o });

describe('pollDelay', () => {
  it('polls every 2 s while the lesson is busy or a section is updating', () => {
    expect(pollDelay(true, null, false)).toBe(2000);
    expect(pollDelay(false, [sec(), sec({ updating: true, stale: true })], false)).toBe(2000);
  });
  it('backs off to 10 s when sections are only stale', () => {
    expect(pollDelay(false, [sec({ stale: true })], false)).toBe(10_000);
  });
  it('keeps retrying after a failed load, and stops when nothing is pending', () => {
    expect(pollDelay(false, null, true)).toBe(5000);
    expect(pollDelay(false, [sec()], true)).toBe(5000);
    expect(pollDelay(false, [sec()], false)).toBeNull();
    expect(pollDelay(false, null, false)).toBeNull();
  });
});
