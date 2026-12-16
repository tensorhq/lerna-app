import { describe, it, expect } from 'vitest';
import { parseCodeHref, isCodeHref, stripCodeLinks } from '@/lib/repo/links';

describe('parseCodeHref', () => {
  it.each([
    ['code:src/a.ts', { path: 'src/a.ts', start: null, end: null }],
    ['code:src/a.ts#L4', { path: 'src/a.ts', start: 4, end: 4 }],
    ['code:src/a.ts#L4-L9', { path: 'src/a.ts', start: 4, end: 9 }],
  ])('parses %s', (href, want) => {
    expect(parseCodeHref(href)).toEqual(want);
  });
  it('decodes percent-encoded paths', () => {
    expect(parseCodeHref('code:docs/Read%20me.md')).toEqual({ path: 'docs/Read me.md', start: null, end: null });
  });
  it.each([
    'code:/etc/passwd', 'code:../x', 'code:a/../../x', 'code:%2e%2e/x', 'code:a#L9-L4', 'code:a#L0', 'code:a#L0-L3',
    'code:', 'code:a#nope', 'code:a%', 'paper:x',
  ])('rejects %s', (href) => {
    expect(parseCodeHref(href)).toBeNull();
  });
});

describe('isCodeHref', () => {
  it('matches the code: scheme only', () => {
    expect(isCodeHref('code:a.ts')).toBe(true);
    expect(isCodeHref('paper:p2')).toBe(false);
    expect(isCodeHref('https://x.com')).toBe(false);
  });
});

describe('stripCodeLinks', () => {
  it('keeps the link text', () => {
    expect(stripCodeLinks('See [server.ts:40-58](code:src/server.ts#L40-L58) now.')).toBe('See server.ts:40-58 now.');
  });
  it('leaves inline, fenced and indented code alone', () => {
    const inline = 'use `[a](code:a.ts)` ok';
    expect(stripCodeLinks(inline)).toBe(inline);
    const fence = '```\n[a](code:a.ts#L1)\n```';
    expect(stripCodeLinks(fence)).toBe(fence);
    const ind = '    [a](code:a.ts)';
    expect(stripCodeLinks(ind)).toBe(ind);
  });
  it('leaves other links alone', () => {
    expect(stripCodeLinks('[x](https://e.com)')).toBe('[x](https://e.com)');
  });
  it('strips a link whose text is inline code, keeping the backticks', () => {
    expect(stripCodeLinks('see [`parse()`](code:a.ts#L1) ok')).toBe('see `parse()` ok');
  });
  it('leaves a fence holding a code link untouched', () => {
    const fence = '```\n[x](code:y)\n```';
    expect(stripCodeLinks(fence)).toBe(fence);
  });
});
