import { describe, it, expect } from 'vitest';
import { joinTextItems, findQuote, resolveTarget, sectionAt } from '@/lib/paper/quote';

describe('joinTextItems', () => {
  it('adds a newline after items with hasEOL', () => {
    expect(joinTextItems([{ str: 'a' }, { str: 'b', hasEOL: true }, { str: 'c' }])).toBe('ab\nc');
  });
});

describe('findQuote', () => {
  it('ignores case and whitespace', () => {
    const h = findQuote(['Hello   World  again'], 'hello world');
    expect(h).toEqual({ page: 1, start: 0, end: 13 });
  });
  it('treats hyphens, U+2010 and soft hyphens as absent, applies NFKC', () => {
    expect(findQuote(['the e‐ffect'], 'effect')).not.toBeNull();
    expect(findQuote(['the ef­fect'], 'effect')).not.toBeNull();
    expect(findQuote(['the eﬃcient way'], 'efficient')).not.toBeNull();
    expect(findQuote(['ﬁnd it'], 'find it')).not.toBeNull();
  });
  it('matches across line-break hyphenation and maps back', () => {
    const p = 'we re-\nplace the soft-\nmax with';
    const h = findQuote([p], 'we replace the softmax with')!;
    expect(h).toEqual({ page: 1, start: 0, end: p.length });
    const mid = findQuote(['x. ' + p + ' y'], 'we replace the softmax with')!;
    const s = ('x. ' + p + ' y').slice(mid.start, mid.end);
    expect(s.startsWith('we')).toBe(true);
    expect(s.endsWith('with')).toBe(true);
  });
  it('returns null for quotes under 4 normalized chars', () => {
    expect(findQuote(['a b c d e'], 'a b c')).toBeNull();
    expect(findQuote(['abc abc'], 'abc')).toBeNull();
  });
  it('first page wins', () => {
    expect(findQuote(['nothing', 'the same text', 'the same text'], 'the same text')!.page).toBe(2);
  });
  it('ignores curly quotes around the phrase', () => {
    expect(findQuote(['we replace it'], '“we replace it”')).toEqual({ page: 1, start: 0, end: 13 });
  });
  it('returns null when absent', () => {
    expect(findQuote(['abc def'], 'zzzz')).toBeNull();
  });
});

describe('resolveTarget', () => {
  const pages = ['Intro. Figure 2 shows the model.\nmore', 'Figure 2: The architecture.\nTable 1. Results.'];
  it('q/ behaves like findQuote', () => {
    expect(resolveTarget(pages, 'q/' + encodeURIComponent('the architecture'))).toEqual(findQuote(pages, 'the architecture'));
  });
  it('figure-2 prefers the caption', () => {
    const h = resolveTarget(pages, 'figure-2') as { page: number; start: number; end: number };
    expect(h.page).toBe(2);
    expect(pages[1].slice(h.start, h.end)).toMatch(/^Figure 2:/);
  });
  it('fig-2 and table-1 work', () => {
    expect(resolveTarget(pages, 'fig-2')).toMatchObject({ page: 2 });
    const t = resolveTarget(pages, 'table-1') as { page: number; start: number; end: number };
    expect(t.page).toBe(2);
    expect(pages[1].slice(t.start, t.end)).toMatch(/^Table 1\./);
  });
  it('pN gives a page', () => {
    const ten = Array.from({ length: 10 }, () => 'x');
    expect(resolveTarget(ten, 'p4')).toEqual({ page: 4 });
    expect(resolveTarget(ten, 'p99')).toBeNull();
    expect(resolveTarget(ten, 'p0')).toBeNull();
  });
  it('anything else gives null', () => {
    expect(resolveTarget(pages, 'bogus')).toBeNull();
    expect(resolveTarget(pages, 'figure-9')).toBeNull();
  });
});

describe('sectionAt', () => {
  const page = '3 Model Architecture\nsome text\n3.1 Encoder and Decoder Stacks\nbody text here';
  it('returns the nearest heading before the offset', () => {
    expect(sectionAt([page], 1, page.indexOf('body'))).toBe('3.1 Encoder and Decoder Stacks');
  });
  it('looks back across pages', () => {
    expect(sectionAt([page, 'more text'], 2, 3)).toBe('3.1 Encoder and Decoder Stacks');
  });
  it('returns null with no heading', () => {
    expect(sectionAt(['just text\nmore text'], 1, 15)).toBeNull();
  });
});
