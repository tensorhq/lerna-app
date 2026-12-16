import { describe, it, expect } from 'vitest';
import { paperLinkify, stripPaperLinks, isPaperHref } from '@/lib/paper/links';

describe('paperLinkify', () => {
  it('rewrites quoted links', () => {
    expect(paperLinkify('[§3.1](paper:"we replace the softmax")')).toBe('[§3.1](paper:q/we%20replace%20the%20softmax)');
  });
  it('handles curly quotes and parentheses', () => {
    expect(paperLinkify('[a](paper:“f(x) is”)')).toBe('[a](paper:q/f%28x%29%20is)');
  });
  it('leaves other targets alone', () => {
    expect(paperLinkify('[Fig](paper:figure-2)')).toBe('[Fig](paper:figure-2)');
  });
  it('leaves fenced, inline and indented code alone', () => {
    const fence = '```\n[a](paper:"x y z w")\n```';
    expect(paperLinkify(fence)).toBe(fence);
    const inline = 'see `[a](paper:"x y z w")` ok';
    expect(paperLinkify(inline)).toBe(inline);
    const ind = '    [a](paper:"x y z w")';
    expect(paperLinkify(ind)).toBe(ind);
    expect(paperLinkify(fence + '\n[b](paper:"q r s t")')).toBe(fence + '\n[b](paper:q/q%20r%20s%20t)');
  });
});

describe('paperLinkify indentation', () => {
  it('rewrites links in nested list items and continuations', () => {
    const md = '1. Step\n    - see [x](paper:"alpha beta")\n\n    more [y](paper:"gamma delta")';
    expect(paperLinkify(md)).toBe('1. Step\n    - see [x](paper:q/alpha%20beta)\n\n    more [y](paper:q/gamma%20delta)');
  });
  it('leaves a real indented code block alone', () => {
    const md = 'Para text.\n\n    [a](paper:"x y z w")\n\n    [b](paper:"q r s t")\n\nAfter [c](paper:"m n o p")';
    expect(paperLinkify(md)).toBe('Para text.\n\n    [a](paper:"x y z w")\n\n    [b](paper:"q r s t")\n\nAfter [c](paper:q/m%20n%20o%20p)');
  });
});

describe('isPaperHref', () => {
  it('detects paper: hrefs', () => {
    expect(isPaperHref('paper:p4')).toBe(true);
    expect(isPaperHref('https://x.com')).toBe(false);
  });
});

describe('stripPaperLinks', () => {
  it('turns quoted, id and curly-quoted paper links into plain text', () => {
    expect(stripPaperLinks('See [§3.1](paper:"we replace the softmax") and [Figure 2](paper:figure-2) or [p. 4](paper:“x (y)”).'))
      .toBe('See §3.1 and Figure 2 or p. 4.');
  });
  it('leaves other links, code and link-free text alone', () => {
    const md = 'a [b](https://x.org) `[c](paper:"d")`\n\n```\n[e](paper:f)\n```\n\n    [g](paper:h)\n';
    expect(stripPaperLinks(md)).toBe(md);
  });
});

describe('stripPaperLinks with inline-code link text', () => {
  it('strips a link whose text is inline code, keeping the backticks', () => {
    expect(stripPaperLinks('see [`softmax`](paper:"we replace the") ok')).toBe('see `softmax` ok');
    expect(stripPaperLinks('see [`softmax`](paper:p2) ok')).toBe('see `softmax` ok');
  });
  it('leaves a standalone inline code span and a fence alone', () => {
    const s = 'use `[a](paper:p2)` ok\n```\n[x](paper:y)\n```';
    expect(stripPaperLinks(s)).toBe(s);
  });
});
