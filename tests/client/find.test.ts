// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { collectTextNodes, findMatches, stableIndex, stepIndex, findAction, type FindMatch } from '@/lib/client/find';

function mk(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}
afterEach(() => { document.body.innerHTML = ''; });

const texts = (nodes: Text[]) => nodes.map((t) => t.data);
const matched = (m: FindMatch) => {
  const r = document.createRange();
  r.setStart(m.startNode, m.startOffset);
  r.setEnd(m.endNode, m.endOffset);
  return r.toString();
};

describe('collectTextNodes', () => {
  it('collects text in document order', () => {
    const el = mk('<p>one <b>two</b></p><p>three</p>');
    expect(texts(collectTextNodes(el))).toEqual(['one ', 'two', 'three']);
  });

  it('skips KaTeX MathML, inputs, the composer, the find bar, the ask popover, scripts and styles', () => {
    const el = mk(
      '<p>a</p>'
      + '<span class="katex"><span class="katex-mathml"><math><mi>x</mi></math></span><span class="katex-html">x</span></span>'
      + '<textarea>draft</textarea><select><option>opt</option></select>'
      + '<div class="composer"><label>Your reply</label></div>'
      + '<div class="find-bar"><span>3/12</span></div>'
      + '<form class="ask"><label>Ask in the margin</label></form>'
      + '<script>var s</script><style>.x{}</style>'
      + '<div data-find-skip><p>skipped</p></div>'
      + '<p>b</p>',
    );
    expect(texts(collectTextNodes(el))).toEqual(['a', 'x', 'b']);
  });

  it('skips hidden elements: the hidden attribute, display:none, visibility:hidden', () => {
    const el = mk(
      '<div hidden><p>gone</p></div>'
      + '<div style="display:none"><p>none</p></div>'
      + '<div style="visibility:hidden"><p>invisible</p><p style="visibility:visible">shown again</p></div>'
      + '<p>kept</p>',
    );
    expect(texts(collectTextNodes(el))).toEqual(['shown again', 'kept']);
  });

  it('skips the sticky lesson and book headers', () => {
    const el = mk('<header class="outline"><h1>Title</h1></header><header class="book-bar">Book</header><main>body</main>');
    expect(texts(collectTextNodes(el))).toEqual(['body']);
  });
});

describe('findMatches', () => {
  it('finds every match case-insensitively', () => {
    const el = mk('<p>Softmax and softmax and SOFTMAX</p>');
    const ms = findMatches(collectTextNodes(el), 'softmax');
    expect(ms.map(matched)).toEqual(['Softmax', 'softmax', 'SOFTMAX']);
  });

  it('keeps diacritics as they are', () => {
    const el = mk('<p>café cafe Café</p>');
    expect(findMatches(collectTextNodes(el), 'café').map(matched)).toEqual(['café', 'Café']);
    expect(findMatches(collectTextNodes(el), 'cafe').map(matched)).toEqual(['cafe']);
  });

  it('matches across inline elements', () => {
    const el = mk('<p>the soft<em>max</em> function</p>');
    const ms = findMatches(collectTextNodes(el), 'softmax');
    expect(ms).toHaveLength(1);
    expect(matched(ms[0])).toBe('softmax');
    expect(ms[0].startNode.data).toBe('the soft');
    expect(ms[0].endNode.data).toBe('max');
  });

  it('never matches across block boundaries', () => {
    const el = mk('<p>soft</p><p>max</p><ul><li>a</li><li>b</li></ul>');
    expect(findMatches(collectTextNodes(el), 'softmax')).toEqual([]);
    expect(findMatches(collectTextNodes(el), 'ab')).toEqual([]);
  });

  it('treats runs of whitespace as one space', () => {
    const el = mk('<p>soft\n   max</p>');
    expect(findMatches(collectTextNodes(el), 'soft max').map(matched)).toEqual(['soft\n   max']);
  });

  it('returns non-overlapping matches', () => {
    const el = mk('<p>aaaa</p>');
    expect(findMatches(collectTextNodes(el), 'aa')).toHaveLength(2);
  });

  it('an empty query matches nothing', () => {
    const el = mk('<p>text</p>');
    expect(findMatches(collectTextNodes(el), '')).toEqual([]);
  });

  it('keeps offsets right when lowercasing would change a character’s length', () => {
    const el = mk('<p>İstanbul x</p>');
    const ms = findMatches(collectTextNodes(el), 'x');
    expect(ms.map(matched)).toEqual(['x']);
  });
});

describe('stepIndex', () => {
  it('steps and wraps both ways', () => {
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
  });
  it('is -1 with no matches', () => {
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });
});

describe('stableIndex', () => {
  it('follows the same match when it is still there, even if its index moved', () => {
    const el = mk('<p>x y x</p>');
    const before = findMatches(collectTextNodes(el), 'x');
    const p = document.createElement('p');
    p.textContent = 'x first';
    el.prepend(p);
    const after = findMatches(collectTextNodes(el), 'x');
    expect(stableIndex(before, 1, after)).toBe(2);
  });

  it('keeps the index when the match’s nodes were replaced', () => {
    const el = mk('<p>x x x</p>');
    const before = findMatches(collectTextNodes(el), 'x');
    el.innerHTML = '<p>x x x x</p>';
    const after = findMatches(collectTextNodes(el), 'x');
    expect(stableIndex(before, 1, after)).toBe(1);
  });

  it('clamps to the last match when fewer remain, and is -1 with none', () => {
    const el = mk('<p>x x x</p>');
    const before = findMatches(collectTextNodes(el), 'x');
    el.innerHTML = '<p>x</p>';
    expect(stableIndex(before, 2, findMatches(collectTextNodes(el), 'x'))).toBe(0);
    el.innerHTML = '<p>y</p>';
    expect(stableIndex(before, 2, findMatches(collectTextNodes(el), 'x'))).toBe(-1);
  });

  it('starts at the first match when there was no current one', () => {
    const el = mk('<p>x x</p>');
    expect(stableIndex([], -1, findMatches(collectTextNodes(el), 'x'))).toBe(0);
  });
});

describe('findAction', () => {
  const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => new KeyboardEvent('keydown', { key: k, ...mods });
  it('⌘F / ⌘G / ⇧⌘G on macOS', () => {
    expect(findAction(key('f', { metaKey: true }), true)).toBe('open');
    expect(findAction(key('g', { metaKey: true }), true)).toBe('next');
    expect(findAction(key('G', { metaKey: true, shiftKey: true }), true)).toBe('prev');
    expect(findAction(key('f', { ctrlKey: true }), true)).toBeNull();
  });
  it('Ctrl-F / Ctrl-G elsewhere', () => {
    expect(findAction(key('f', { ctrlKey: true }), false)).toBe('open');
    expect(findAction(key('g', { ctrlKey: true }), false)).toBe('next');
    expect(findAction(key('g', { ctrlKey: true, shiftKey: true }), false)).toBe('prev');
    expect(findAction(key('f', { metaKey: true }), false)).toBeNull();
  });
  it('ignores other keys and extra modifiers', () => {
    expect(findAction(key('f'), true)).toBeNull();
    expect(findAction(key('f', { metaKey: true, altKey: true }), true)).toBeNull();
    expect(findAction(key('F', { metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(findAction(key('h', { metaKey: true }), true)).toBeNull();
  });
});
