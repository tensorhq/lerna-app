// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { anchorHost, hostFor } from '@/lib/anchor/hosts';
import { createAnchor } from '@/lib/anchor/textQuote';
import type { PaperAnchor } from '@/lib/types';

beforeAll(() => {
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v.replace(/["\\]/g, '\\$&') };
});
afterEach(() => { document.body.innerHTML = ''; });

function surface(): HTMLElement {
  const s = document.createElement('div');
  s.innerHTML = `
    <article data-teacher-message="" data-message-id="m1"><p>Hello <em>there</em> world.</p></article>
    <article data-teacher-message="" class="is-streaming"><p>Still writing</p></article>
    <section class="paper-page" data-paper-page="1">
      <div class="textLayer" data-paper-text="" data-paper-id="1706.03762v7" data-page="1"><span>Attention is all</span><span> you need.</span></div>
    </section>
    <section class="paper-page" data-paper-page="2">
      <div class="textLayer" data-paper-text="" data-paper-id="1706.03762v7" data-page="2"><span>We replace the softmax.</span></div>
    </section>
    <section class="paper-page" data-paper-page="3"></section>`;
  document.body.appendChild(s);
  return s;
}
const paper = (page: number): PaperAnchor => ({ kind: 'paper', paperId: '1706.03762v7', page, exact: 'x', prefix: '', suffix: '' });

describe('hostFor', () => {
  it('finds a message host', () => {
    const s = surface();
    expect(hostFor(s, createAnchor('m1', 'abc', 0, 1))).toBe(s.querySelector('[data-message-id="m1"]'));
    expect(hostFor(s, createAnchor('nope', 'abc', 0, 1))).toBeNull();
  });

  it('finds a paper page text layer', () => {
    const s = surface();
    expect(hostFor(s, paper(2))).toBe(s.querySelector('[data-paper-text][data-page="2"]'));
  });

  it('returns null for a page whose text layer is missing, or another paper', () => {
    const s = surface();
    expect(hostFor(s, paper(3))).toBeNull();
    expect(hostFor(s, { ...paper(1), paperId: 'other v1' })).toBeNull();
  });
});

describe('anchorHost', () => {
  it('a text node inside a text layer gives a paper anchor with the right page and paper', () => {
    const s = surface();
    const layer = s.querySelector<HTMLElement>('[data-page="1"]')!;
    const text = layer.querySelectorAll('span')[1].firstChild!;
    const h = anchorHost(text)!;
    expect(h.el).toBe(layer);
    const plain = 'Attention is all you need.';
    const a = h.anchor(plain, 17, 20);
    expect(a).toEqual({ kind: 'paper', paperId: '1706.03762v7', page: 1, exact: 'you', prefix: 'Attention is all ', suffix: ' need.' });
  });

  it('paper anchors use createAnchor clipping and context', () => {
    const s = surface();
    const layer = s.querySelector<HTMLElement>('[data-page="2"]')!;
    const plain = 'p'.repeat(100) + 'x'.repeat(3000) + 's'.repeat(100);
    const a = anchorHost(layer)!.anchor(plain, 100, 3100) as PaperAnchor;
    const m = createAnchor('m', plain, 100, 3100);
    expect(a.exact).toBe(m.exact);
    expect(a.exact.length).toBe(2000);
    expect(a.prefix).toBe(m.prefix);
    expect(a.prefix.length).toBe(32);
    expect(a.suffix).toBe(m.suffix);
  });

  it('a finished message gives a message anchor, as before', () => {
    const s = surface();
    const em = s.querySelector('em')!.firstChild!;
    const h = anchorHost(em)!;
    expect(h.el).toBe(s.querySelector('[data-message-id="m1"]'));
    expect(h.anchor('Hello there world.', 6, 11)).toEqual(createAnchor('m1', 'Hello there world.', 6, 11));
  });

  it('inside a streaming message (no id) or outside any host: null', () => {
    const s = surface();
    expect(anchorHost(s.querySelector('.is-streaming p')!.firstChild)).toBeNull();
    expect(anchorHost(s.querySelector('[data-paper-page="3"]'))).toBeNull();
    expect(anchorHost(null)).toBeNull();
  });
});
