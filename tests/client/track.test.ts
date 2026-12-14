import { describe, it, expect } from 'vitest';
import { SLOT_GAP, TITLE_MIN, chooseTrackMode, narrower } from '@/lib/client/track';

// Measured in the desktop app at 1280px: 8 steps, "Neural networks from scratch" current.
const track = { full: 316 + 186, stepTitle: 186 };
const title = 420;
const need = (w: number) => Math.min(title, TITLE_MIN) + SLOT_GAP + w;

describe('chooseTrackMode (measured widths)', () => {
  it('shows the whole track with the current title when it fits beside the minimum title', () => {
    expect(chooseTrackMode({ space: 2000, titleWidth: title, track })).toBe('full');
    expect(chooseTrackMode({ space: need(502), titleWidth: title, track })).toBe('full');
  });
  it('drops the step title before the track would have to shrink', () => {
    expect(chooseTrackMode({ space: need(502) - 1, titleWidth: title, track })).toBe('dots');
    expect(chooseTrackMode({ space: need(316), titleWidth: title, track })).toBe('dots');
  });
  it('the 275px slot that overlapped the counter (track 316px) gets the current step only', () => {
    expect(chooseTrackMode({ space: 275 + SLOT_GAP + TITLE_MIN, titleWidth: title, track })).toBe('current');
    expect(chooseTrackMode({ space: need(316) - 1, titleWidth: title, track })).toBe('current');
    expect(chooseTrackMode({ space: 0, titleWidth: title, track })).toBe('current');
  });
  it('a short lesson title reserves only its own width', () => {
    expect(chooseTrackMode({ space: 60 + SLOT_GAP + 502, titleWidth: 60, track })).toBe('full');
  });
  it('steps down one mode at a time', () => {
    expect(narrower('full')).toBe('dots');
    expect(narrower('dots')).toBe('current');
    expect(narrower('current')).toBe('current');
  });
});
