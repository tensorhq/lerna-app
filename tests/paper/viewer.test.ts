import { describe, it, expect } from 'vitest';
import { fitScale, stepZoom, ZOOMS, keepCanvases, keepRadius, sameScale, positionOf, scrollFor } from '@/lib/paper/client/viewer';

describe('viewer helpers', () => {
  it('fitScale fits the width less padding', () => {
    expect(fitScale(832, 612)).toBeCloseTo(1.307, 3);
    expect(fitScale(0, 612)).toBeGreaterThan(0);
  });
  it('stepZoom walks the ladder', () => {
    expect(ZOOMS).toEqual([0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3]);
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(3, 1)).toBe(3);
    expect(stepZoom(0.5, -1)).toBe(0.5);
    expect(stepZoom(1.1, -1)).toBe(1);
    expect(stepZoom(1.1, 1)).toBe(1.25);
  });
  it('keepCanvases keeps a radius around visible pages, clamped', () => {
    expect([...keepCanvases([5], 20)].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect([...keepCanvases([19, 20], 20)].sort((a, b) => a - b)[0]).toBe(13);
    expect(keepCanvases([], 20).size).toBe(0);
  });
  it('positionOf and scrollFor are inverses', () => {
    const heights = [100, 200, 100], tops = [0, 110, 320];
    const pos = positionOf(tops, heights, 160);
    expect(pos.page).toBe(2);
    expect(pos.offset).toBeCloseTo(0.25);
    expect(scrollFor(tops, heights, pos)).toBeCloseTo(160);
    expect(positionOf(tops, heights, 0)).toEqual({ page: 1, offset: 0 });
    expect(positionOf(tops, heights, 9999).page).toBe(3);
  });
  it('sameScale ignores sub-thousandth differences', () => {
    expect(sameScale(1, 1.0001)).toBe(true);
    expect(sameScale(1, 1.25)).toBe(false);
  });
  it('keepRadius shrinks as canvases grow', () => {
    const px = (scale: number, dpr: number) => Math.floor(612 * scale * dpr) * Math.floor(792 * scale * dpr);
    expect(keepRadius(px(fitScale(832, 612), 2))).toBe(6);
    expect(keepRadius(px(3, 2))).toBeLessThanOrEqual(2);
    expect(keepRadius(1e12)).toBe(1);
    expect(keepRadius(0)).toBe(6);
  });
});
