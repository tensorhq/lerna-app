// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BookPicker } from '@/components/BookPicker';
import type { Book } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const books = [
  { id: 'b1', title: 'Physics', isJournal: false },
  { id: 'j', title: 'Journal', isJournal: true },
] as unknown as Book[];

let roots: Root[] = [];
let host: HTMLElement;
async function mount(onChange = vi.fn()) {
  host = document.createElement('div');
  document.body.appendChild(host);
  const r = createRoot(host);
  roots.push(r);
  await act(async () => {
    r.render(<BookPicker inline books={books} value="j" onChange={onChange} onBooksChange={() => {}} label="Book for this lesson" />);
  });
  return onChange;
}
afterEach(() => { roots.forEach((r) => act(() => r.unmount())); roots = []; host?.remove(); });

const choose = (sel: HTMLSelectElement, v: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, v);
  sel.dispatchEvent(new Event('change', { bubbles: true }));
});

describe('BookPicker inline', () => {
  it('shows "Goes in" tied to the select, with the current book selected', async () => {
    await mount();
    const label = host.querySelector('label')!;
    expect(label.textContent).toBe('Goes in');
    const sel = host.querySelector('select')!;
    expect(label.htmlFor).toBe(sel.id);
    expect(sel.selectedOptions[0].textContent).toBe('Journal');
  });

  it('calls onChange for another book', async () => {
    const onChange = await mount();
    await choose(host.querySelector('select')!, 'b1');
    expect(onChange).toHaveBeenCalledWith('b1');
  });

  it('"New book…" swaps in the naming input', async () => {
    const onChange = await mount();
    await choose(host.querySelector('select')!, '__new__');
    expect(onChange).not.toHaveBeenCalled();
    expect(host.querySelector('input[aria-label="New book title"]')).not.toBeNull();
  });
});
