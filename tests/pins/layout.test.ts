import { describe, it, expect } from 'vitest';
import { layoutPins } from '@/lib/pins/layout';

describe('layoutPins', () => {
  it('keeps anchors aligned when there is room', () => {
    expect(layoutPins([{ id: 'a', anchorTop: 10, height: 20 }, { id: 'b', anchorTop: 100, height: 20 }]))
      .toEqual([{ id: 'a', top: 10 }, { id: 'b', top: 100 }]);
  });
  it('pushes overlapping pins down', () => {
    expect(layoutPins([{ id: 'a', anchorTop: 10, height: 50 }, { id: 'b', anchorTop: 20, height: 30 }], 8))
      .toEqual([{ id: 'a', top: 10 }, { id: 'b', top: 68 }]);
  });
  it('orders results by anchor', () => {
    const out = layoutPins([{ id: 'b', anchorTop: 200, height: 10 }, { id: 'a', anchorTop: 5, height: 10 }]);
    expect(out.map(o => o.id)).toEqual(['a', 'b']);
  });
});
