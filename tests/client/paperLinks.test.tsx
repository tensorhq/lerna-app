// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Markdown } from '@/components/Markdown';
import { PaperLinksContext, type PaperLinks } from '@/components/paper/PaperLinks';
import { paperLinkify } from '@/lib/paper/links';
import { resolveTarget } from '@/lib/paper/quote';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pages = ['Abstract\nWe replace the softmax with a kernel.\n', 'Figure 1: The model architecture.\nMore text.'];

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

function links() {
  const open = vi.fn<PaperLinks['open']>();
  return { resolve: (t: string) => resolveTarget(pages, t), open };
}
const md = (s: string) => paperLinkify(s);

describe('paper links in Markdown', () => {
  it('a quote that resolves is a clickable a.paper-ref that opens page 1', () => {
    const ctx = links();
    const host = mount(<PaperLinksContext.Provider value={ctx}><Markdown text={md('See [§1](paper:"we replace the softmax").')} /></PaperLinksContext.Provider>);
    const a = host.querySelector('a.paper-ref') as HTMLAnchorElement;
    expect(a).not.toBeNull();
    expect(a.textContent).toBe('§1');
    expect(a.getAttribute('href')).toBe('#');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => { a.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(ctx.open).toHaveBeenCalledTimes(1);
    expect(ctx.open.mock.calls[0][0]).toMatchObject({ page: 1 });
  });

  it('a quote not in the paper is plain text, with no a', () => {
    const host = mount(<PaperLinksContext.Provider value={links()}><Markdown text={md('See [§9](paper:"not in the paper").')} /></PaperLinksContext.Provider>);
    expect(host.querySelector('a')).toBeNull();
    expect(host.querySelector('span')?.textContent).toBe('§9');
    expect(host.textContent).toBe('See §9.');
  });

  it('a figure target resolves', () => {
    const ctx = links();
    const host = mount(<PaperLinksContext.Provider value={ctx}><Markdown text={md('[Figure 1](paper:figure-1)')} /></PaperLinksContext.Provider>);
    const a = host.querySelector('a.paper-ref')!;
    expect(a.textContent).toBe('Figure 1');
    act(() => { a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(ctx.open.mock.calls[0][0]).toMatchObject({ page: 2 });
  });

  it('outside the context, paper: links are plain text', () => {
    const host = mount(<Markdown text={md('See [§1](paper:"we replace the softmax") and [p.2](paper:p2).')} />);
    expect(host.querySelector('a')).toBeNull();
    expect(host.textContent).toBe('See §1 and p.2.');
  });

  it('keeps paper: hrefs through urlTransform (the context sees the target)', () => {
    const resolve = vi.fn(() => null);
    mount(<PaperLinksContext.Provider value={{ resolve, open: () => {} }}><Markdown text={md('[x](paper:"we replace the softmax") [y](paper:p2)')} /></PaperLinksContext.Provider>);
    expect(resolve.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['q/we%20replace%20the%20softmax', 'p2']);
  });

  it('other links render as before', () => {
    const host = mount(<PaperLinksContext.Provider value={links()}><Markdown text={'[site](https://example.com "T") [bad](javascript:alert(1))'} /></PaperLinksContext.Provider>);
    const as = host.querySelectorAll('a');
    expect(as.length).toBe(2);
    expect(as[0].getAttribute('href')).toBe('https://example.com');
    expect(as[0].getAttribute('title')).toBe('T');
    expect(as[0].className).toBe('');
    expect(as[1].getAttribute('href')).toBe('');
  });
});
