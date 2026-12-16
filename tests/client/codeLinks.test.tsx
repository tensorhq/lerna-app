// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Markdown } from '@/components/Markdown';
import { CodeLinksContext, type CodeLinks } from '@/components/repo/CodeLinks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => { root.render(node); });
  return host;
}
afterEach(() => {
  act(() => { for (const r of roots) r.unmount(); });
  roots = [];
  document.body.innerHTML = '';
});

describe('code links in Markdown', () => {
  it('a link that resolves is clickable and opens the resolved target', () => {
    const open = vi.fn<CodeLinks['open']>();
    const ctx: CodeLinks = { resolve: (t) => t, open };
    const host = mount(<CodeLinksContext.Provider value={ctx}><Markdown text="See [x](code:a.ts#L2)." /></CodeLinksContext.Provider>);
    const a = host.querySelector('a.code-ref') as HTMLAnchorElement;
    expect(a.textContent).toBe('x');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => { a.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith({ path: 'a.ts', start: 2, end: 2 });
  });

  it('when resolve returns null the link is plain text', () => {
    const ctx: CodeLinks = { resolve: () => null, open: () => {} };
    const host = mount(<CodeLinksContext.Provider value={ctx}><Markdown text="See [x](code:a.ts#L2)." /></CodeLinksContext.Provider>);
    expect(host.querySelector('a')).toBeNull();
    expect(host.textContent).toBe('See x.');
  });

  it('an unsafe path is plain text without asking resolve', () => {
    const resolve = vi.fn(() => null);
    const host = mount(<CodeLinksContext.Provider value={{ resolve, open: () => {} }}><Markdown text="[x](code:../secret)" /></CodeLinksContext.Provider>);
    expect(host.querySelector('a')).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('without a provider the link is plain text', () => {
    const host = mount(<Markdown text="See [x](code:a.ts#L2)." />);
    expect(host.querySelector('a')).toBeNull();
    expect(host.textContent).toBe('See x.');
  });
});
