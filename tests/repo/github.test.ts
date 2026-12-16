import { describe, it, expect } from 'vitest';
import { parseGithubRef, splitTail, repoId } from '@/lib/repo/github';

describe('parseGithubRef', () => {
  it.each([
    ['https://github.com/vercel/next.js', { owner: 'vercel', repo: 'next.js', tail: null }],
    ['https://github.com/vercel/next.js.git', { owner: 'vercel', repo: 'next.js', tail: null }],
    ['github.com/a/b/', { owner: 'a', repo: 'b', tail: null }],
    ['https://github.com/a/b/tree/feature/x/src/lib', { owner: 'a', repo: 'b', tail: 'feature/x/src/lib' }],
    ['git@github.com:a/b.git', { owner: 'a', repo: 'b', tail: null }],
  ])('parses %s', (s, want) => expect(parseGithubRef(s)).toEqual(want));

  it('trims whitespace and accepts http and www', () => {
    expect(parseGithubRef('  https://github.com/a/b  ')).toEqual({ owner: 'a', repo: 'b', tail: null });
    expect(parseGithubRef('http://github.com/a/b')).toEqual({ owner: 'a', repo: 'b', tail: null });
    expect(parseGithubRef('https://www.github.com/a/b')).toEqual({ owner: 'a', repo: 'b', tail: null });
  });

  it('ignores query strings and fragments', () => {
    expect(parseGithubRef('https://github.com/a/b?tab=readme#top')).toEqual({ owner: 'a', repo: 'b', tail: null });
    expect(parseGithubRef('https://github.com/a/b/tree/main/src?x=1#y')).toEqual({ owner: 'a', repo: 'b', tail: 'main/src' });
  });

  it('accepts bare owner/repo only with bare', () => {
    expect(parseGithubRef('input/output')).toBeNull();
    expect(parseGithubRef('a/b', { bare: true })).toEqual({ owner: 'a', repo: 'b', tail: null });
  });

  it.each(['https://gitlab.com/a/b', 'https://github.com/a', 'https://github.com/a/b/issues/1', 'a/b/c'])('rejects %s', (s) =>
    expect(parseGithubRef(s, { bare: true })).toBeNull());

  it('rejects a bare /tree with no ref and empty input', () => {
    expect(parseGithubRef('https://github.com/a/b/tree')).toBeNull();
    expect(parseGithubRef('https://github.com/a/b/tree/')).toBeNull();
    expect(parseGithubRef('   ')).toBeNull();
  });

  it('rejects repo names . and .. and invalid owners', () => {
    expect(parseGithubRef('https://github.com/a/.')).toBeNull();
    expect(parseGithubRef('https://github.com/a/..')).toBeNull();
    expect(parseGithubRef('https://github.com/-a_b/c')).toBeNull();
    expect(parseGithubRef('https://github.com/' + 'x'.repeat(40) + '/c')).toBeNull();
  });
});

describe('splitTail', () => {
  it('prefers the longest matching ref', async () => {
    const refs = new Set(['feature', 'feature/x']);
    expect(await splitTail('feature/x/src/lib', async (c) => refs.has(c))).toEqual({ ref: 'feature/x', subpath: 'src/lib' });
    expect(await splitTail('main', async (c) => c === 'main')).toEqual({ ref: 'main', subpath: '' });
    expect(await splitTail('nope/x', async () => false)).toBeNull();
  });
});

describe('repoId', () => {
  it('joins owner and repo with the first 12 characters of the sha', () => {
    expect(repoId('a', 'b.c', 'abcdef0123456789')).toBe('a__b.c@abcdef012345');
  });
});
