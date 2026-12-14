import { describe, expect, it } from 'vitest';
import { placeholderOnTab } from '@/lib/client/placeholder';

const tab = { key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
const hint = 'Teach me attention in transformers';

describe('placeholderOnTab', () => {
  it('fills an empty field with the placeholder', () => {
    expect(placeholderOnTab(tab, '', hint)).toBe(hint);
    expect(placeholderOnTab(tab, '   ', hint)).toBe(hint);
  });

  it('leaves Tab alone once something is typed', () => {
    expect(placeholderOnTab(tab, 'rust lifetimes', hint)).toBeNull();
  });

  it('leaves Shift+Tab, modified Tab and other keys alone', () => {
    expect(placeholderOnTab({ ...tab, shiftKey: true }, '', hint)).toBeNull();
    expect(placeholderOnTab({ ...tab, metaKey: true }, '', hint)).toBeNull();
    expect(placeholderOnTab({ ...tab, key: 'Enter' }, '', hint)).toBeNull();
  });
});
