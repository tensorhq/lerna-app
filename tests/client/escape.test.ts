import { describe, it, expect } from 'vitest';
import { escapeLeaves } from '@/lib/client/escape';

const el = (tagName: string, props: Record<string, unknown> = {}) => ({ tagName, ...props }) as unknown as Element;

describe('escapeLeaves', () => {
  it('leaves when nothing or a non-text control has focus', () => {
    expect(escapeLeaves(null, true)).toBe(true);
    expect(escapeLeaves(el('BODY'), true)).toBe(true);
    expect(escapeLeaves(el('BUTTON'), true)).toBe(true);
    expect(escapeLeaves(el('INPUT', { type: 'radio', value: 'on' }), true)).toBe(true);
  });
  it('stays while typing in a field with text', () => {
    expect(escapeLeaves(el('INPUT', { type: 'text', value: 'homeser' }), false)).toBe(false);
    expect(escapeLeaves(el('TEXTAREA', { value: 'x' }), false)).toBe(false);
  });
  it('stays in an empty field when the form has unsaved changes', () => {
    expect(escapeLeaves(el('INPUT', { type: 'text', value: '' }), true)).toBe(false);
  });
  it('leaves from an empty field with nothing unsaved', () => {
    expect(escapeLeaves(el('INPUT', { type: 'text', value: '' }), false)).toBe(true);
  });
});
