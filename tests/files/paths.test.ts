import { describe, it, expect } from 'vitest';
import { findPaths, normalizePath, LIMITS } from '@/lib/files/paths';

const home = '/Users/tester';

describe('findPaths', () => {
  it("finds Finder's quoted, escaped and file:// forms", () => {
    const found = findPaths("see /Users/me/My\\ Paper.pdf and '~/x y/z.png'");
    expect(found).toEqual(['/Users/me/My\\ Paper.pdf', "'~/x y/z.png'"]);
    expect(normalizePath(found[0], home)).toBe('/Users/me/My Paper.pdf');
    expect(normalizePath(found[1], home)).toBe('/Users/tester/x y/z.png');
    expect(findPaths('open file:///Users/me/My%20Paper.pdf now')).toEqual(['file:///Users/me/My%20Paper.pdf']);
    expect(normalizePath('file:///Users/me/My%20Paper.pdf', home)).toBe('/Users/me/My Paper.pdf');
  });

  it('finds double-quoted paths and paths inside backticks', () => {
    expect(findPaths('try "/tmp/a b/c.txt" or `~/a/b.py`')).toEqual(['"/tmp/a b/c.txt"', '~/a/b.py']);
  });

  it('ignores fractions, and/or and URLs', () => {
    expect(findPaths('use 1/2 cup, and/or a / b, see https://example.com/a/b and //x.com/a/b')).toEqual([]);
    expect(findPaths('just / alone and /one')).toEqual([]);
  });

  it('drops trailing punctuation and closing brackets', () => {
    expect(findPaths('open ~/a/b.py.')).toEqual(['~/a/b.py']);
    expect(findPaths('(see /a/b/c.txt), then /d/e.md; ok? /f/g!')).toEqual(['/a/b/c.txt', '/d/e.md', '/f/g']);
  });

  it('dedupes and keeps order', () => {
    expect(findPaths('/a/b ~/c/d /a/b')).toEqual(['/a/b', '~/c/d']);
  });
});

describe('normalizePath', () => {
  it('expands ~ and ~/, strips quotes and resolves', () => {
    expect(normalizePath('~', home)).toBe(home);
    expect(normalizePath('~/a/../b.txt', home)).toBe('/Users/tester/b.txt');
    expect(normalizePath('"/a/b c/d.txt"', home)).toBe('/a/b c/d.txt');
  });
});

describe('LIMITS', () => {
  it('has the file and lesson caps', () => {
    expect(LIMITS).toEqual({ fileBytes: 20 * 1024 * 1024, lessonBytes: 200 * 1024 * 1024, paperBytes: 50 * 1024 * 1024 });
  });
});
