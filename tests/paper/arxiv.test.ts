import { describe, it, expect } from 'vitest';
import { parseArxivRef, paperKey, parseAtom } from '@/lib/paper/arxiv';

describe('parseArxivRef', () => {
  it('accepts scheme-less and export/www hosts', () => {
    const want = { arxivId: '1706.03762', version: 2 };
    for (const r of ['arxiv.org/abs/1706.03762v2', 'www.arxiv.org/pdf/1706.03762v2.pdf', 'export.arxiv.org/abs/1706.03762v2', 'https://export.arxiv.org/abs/1706.03762v2'])
      expect(parseArxivRef(r)).toEqual(want);
    expect(parseArxivRef('arxiv.org/abs/hep-th/9901001')).toEqual({ arxivId: 'hep-th/9901001', version: null });
    expect(parseArxivRef('evil.org/abs/1706.03762')).toBeNull();
  });
  it('parses urls and ids', () => {
    expect(parseArxivRef('https://arxiv.org/abs/1706.03762')).toEqual({ arxivId: '1706.03762', version: null });
    expect(parseArxivRef('https://arxiv.org/pdf/1706.03762v7')).toEqual({ arxivId: '1706.03762', version: 7 });
    expect(parseArxivRef('https://arxiv.org/pdf/1706.03762v7.pdf')).toEqual({ arxivId: '1706.03762', version: 7 });
    expect(parseArxivRef('https://arxiv.org/html/2401.01234v2/')).toEqual({ arxivId: '2401.01234', version: 2 });
    expect(parseArxivRef('arXiv:2401.01234')).toEqual({ arxivId: '2401.01234', version: null });
    expect(parseArxivRef('2401.01234')).toEqual({ arxivId: '2401.01234', version: null });
    expect(parseArxivRef('2401.0123v3')).toEqual({ arxivId: '2401.0123', version: 3 });
    expect(parseArxivRef(' 2401.01234 ')).toEqual({ arxivId: '2401.01234', version: null });
  });
  it('parses old-style ids', () => {
    expect(parseArxivRef('hep-th/9901001')).toEqual({ arxivId: 'hep-th/9901001', version: null });
    expect(parseArxivRef('math.GT/0309136v2')).toEqual({ arxivId: 'math.GT/0309136', version: 2 });
    expect(parseArxivRef('https://arxiv.org/abs/hep-th/9901001')).toEqual({ arxivId: 'hep-th/9901001', version: null });
  });
  it('rejects non-refs', () => {
    expect(parseArxivRef('attention in transformers')).toBeNull();
    expect(parseArxivRef('https://example.com/abs/1706.03762')).toBeNull();
    expect(parseArxivRef('1706.037')).toBeNull();
    expect(parseArxivRef('')).toBeNull();
  });
});

describe('paperKey', () => {
  it('replaces slashes and appends version', () => {
    expect(paperKey('hep-th/9901001', 1)).toBe('hep-th_9901001v1');
    expect(paperKey('1706.03762', 7)).toBe('1706.03762v7');
  });
});

const entry = (title: string, summary: string) => `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>query</title><id>http://arxiv.org/api/x</id>
<entry>
<id>http://arxiv.org/abs/1706.03762v7</id>
<published>2017-06-12T17:57:34Z</published>
<title>${title}</title>
<summary>${summary}</summary>
<author><name>Ashish Vaswani</name></author>
<author><name>Noam Shazeer</name></author>
</entry></feed>`;

describe('parseAtom', () => {
  it('parses an entry', () => {
    const m = parseAtom(entry('Attention Is\n  All You Need', '  The dominant\n models.  '));
    expect(m).toEqual({
      arxivId: '1706.03762', version: 7, title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'], published: '2017-06-12',
      abstract: 'The dominant models.', url: 'https://arxiv.org/abs/1706.03762v7', withdrawn: false,
    });
  });
  it('flags withdrawn', () => {
    expect(parseAtom(entry('T', 'This paper has been Withdrawn by the author'))!.withdrawn).toBe(true);
  });
  it('returns null without entry or on Error', () => {
    expect(parseAtom('<feed><title>x</title></feed>')).toBeNull();
    expect(parseAtom(entry('Error', 'incorrect id format'))).toBeNull();
  });
  it('handles old-style ids', () => {
    const x = entry('T', 'S').replace('1706.03762v7', 'hep-th/9901001v2');
    expect(parseAtom(x)).toMatchObject({ arxivId: 'hep-th/9901001', version: 2 });
  });
});
