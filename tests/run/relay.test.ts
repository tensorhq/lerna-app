import { describe, expect, it } from 'vitest';
import { createCaps, MAX_IMAGE_CHARS, MAX_IMAGE_TOTAL, MAX_IMAGES } from '@/lib/run/relay';
import type { RunOutput } from '@/lib/run/types';

const img = (n: number): RunOutput => ({ type: 'image', png: 'A'.repeat(n) });

describe('createCaps images', () => {
  it('drops an image over 2 000 000 characters and emits truncated once', () => {
    const caps = createCaps();
    expect(caps.add(img(MAX_IMAGE_CHARS))).toEqual([img(MAX_IMAGE_CHARS)]);
    expect(caps.add(img(MAX_IMAGE_CHARS + 1))).toEqual([{ type: 'truncated' }]);
    expect(caps.add(img(MAX_IMAGE_CHARS + 1))).toEqual([]);
    expect(caps.add(img(10))).toEqual([img(10)]); // a small one after a dropped one still fits
  });

  it('caps the images of one run at 8 000 000 characters in all', () => {
    const caps = createCaps();
    const per = MAX_IMAGE_CHARS;
    const out = [1, 2, 3, 4, 5].flatMap(() => caps.add(img(per)));
    expect(out.filter((o) => o.type === 'image')).toHaveLength(MAX_IMAGE_TOTAL / per);
    expect(out.filter((o) => o.type === 'truncated')).toHaveLength(1);
    expect(caps.add({ type: 'truncated' })).toEqual([]);
  });

  it('still caps the count at 10', () => {
    const caps = createCaps();
    const out = Array.from({ length: MAX_IMAGES + 2 }, () => caps.add(img(5))).flat();
    expect(out.filter((o) => o.type === 'image')).toHaveLength(MAX_IMAGES);
    expect(out.filter((o) => o.type === 'truncated')).toHaveLength(1);
  });
});
