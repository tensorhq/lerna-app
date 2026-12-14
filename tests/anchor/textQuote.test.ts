// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createAnchor, resolveAnchor, rangeFromOffsets, offsetsFromRange, plainText } from '@/lib/anchor/textQuote';

function mk(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

describe('textQuote', () => {
  it('round-trips a simple anchor', () => {
    const plain = 'The softmax function turns logits into probabilities.';
    const start = plain.indexOf('softmax');
    const a = createAnchor('m1', plain, start, start + 7);
    expect(a).toMatchObject({ messageId: 'm1', exact: 'softmax' });
    expect(a.prefix).toBe('The ');
    expect(resolveAnchor(plain, a)).toEqual({ start, end: start + 7 });
  });

  it('clips ctx to 32 chars', () => {
    const plain = 'a'.repeat(100) + 'X' + 'b'.repeat(100);
    const a = createAnchor('m', plain, 100, 101);
    expect(a.prefix).toHaveLength(32);
    expect(a.suffix).toHaveLength(32);
  });

  it('resolves the right occurrence using prefix/suffix', () => {
    const plain = 'first softmax here, then second softmax there';
    const second = plain.lastIndexOf('softmax');
    const a = createAnchor('m', plain, second, second + 7);
    expect(resolveAnchor(plain, a)).toEqual({ start: second, end: second + 7 });
  });

  it('ties go to the first occurrence', () => {
    expect(resolveAnchor('ab ab', { messageId: 'm', exact: 'ab', prefix: '', suffix: '' })).toEqual({ start: 0, end: 2 });
  });

  it('returns null when text no longer present', () => {
    expect(resolveAnchor('nothing here', { messageId: 'm', exact: 'softmax', prefix: '', suffix: '' })).toBeNull();
  });

  it('anchors across inline formatting', () => {
    const el = mk('<p><strong>soft</strong>max and <span class="katex"><span class="katex-mathml">x</span><span class="katex-html" aria-hidden="true">x</span></span> done</p>');
    const plain = plainText(el);
    expect(plain).toBe('softmax and x done');
    expect(plain.split('x').length - 1).toBe(1 + 1); // "max" has x, plus math text once
    const start = plain.indexOf('softmax');
    const a = createAnchor('m', plain, start, start + 7);
    const r = rangeFromOffsets(el, start, start + 7);
    expect(r.toString()).toBe('softmax');
    expect(offsetsFromRange(el, r)).toEqual({ start, end: start + 7 });
    // anchor after the math
    const ds = plain.indexOf('done');
    const r2 = rangeFromOffsets(el, ds, ds + 4);
    expect(r2.toString()).toBe('done');
    expect(offsetsFromRange(el, r2)).toEqual({ start: ds, end: ds + 4 });
    expect(resolveAnchor(plain, a)).toEqual({ start, end: start + 7 });
  });

  it('handles element-node boundaries', () => {
    const el = mk('<p>one</p><p>two</p>');
    const r = document.createRange();
    r.setStart(el, 0);
    r.setEnd(el, 2);
    expect(offsetsFromRange(el, r)).toEqual({ start: 0, end: 6 });
  });

  it('offsetsFromRange returns null when the range spans two messages', () => {
    const a = mk('<p>alpha</p>');
    const b = mk('<p>beta</p>');
    const r = document.createRange();
    r.setStart(a.firstChild!.firstChild!, 1);
    r.setEnd(b.firstChild!.firstChild!, 2);
    expect(offsetsFromRange(a, r)).toBeNull();
  });

  it('offsetsFromRange returns null for a collapsed range', () => {
    const a = mk('<p>alpha</p>');
    const r = document.createRange();
    r.setStart(a.firstChild!.firstChild!, 2);
    r.collapse(true);
    expect(offsetsFromRange(a, r)).toBeNull();
  });

  it('plainText ignores run UI', () => {
    const base = mk('<article><p>intro</p><pre><code>x = 1</code></pre><p>after</p></article>');
    const withUi = mk('<article><p>intro</p><pre><code>x = 1</code></pre><div data-anchor-skip><button>Run 42</button>Run 42</div><p>after</p></article>');
    expect(plainText(withUi)).toBe(plainText(base));
    expect(plainText(withUi)).not.toContain('Run 42');
  });
});
