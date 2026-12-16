import { describe, it, expect } from 'vitest';
import { isMarkdownPath, isOutsideHref, repoImageType, resolveRepoPath } from '@/lib/repo/markdown';

describe('isMarkdownPath', () => {
  it('knows Markdown by its extension, any case', () => {
    for (const p of ['README.md', 'docs/Guide.MD', 'x.markdown']) expect(isMarkdownPath(p)).toBe(true);
    for (const p of ['README', 'a.ts', 'md', 'notes.md.txt']) expect(isMarkdownPath(p)).toBe(false);
  });
});

describe('resolveRepoPath', () => {
  it('resolves relative to the file folder, and from the root with a leading slash', () => {
    expect(resolveRepoPath('README.md', 'src/a.ts')).toEqual({ path: 'src/a.ts', start: null, end: null });
    expect(resolveRepoPath('docs/guide/x.md', '../api.md')).toEqual({ path: 'docs/api.md', start: null, end: null });
    expect(resolveRepoPath('docs/x.md', './img/a.png')).toEqual({ path: 'docs/img/a.png', start: null, end: null });
    expect(resolveRepoPath('docs/x.md', '/src/a.ts')).toEqual({ path: 'src/a.ts', start: null, end: null });
  });
  it('keeps a GitHub line fragment, drops a query and other fragments, decodes the path', () => {
    expect(resolveRepoPath('README.md', 'src/a.ts#L3-L9')).toEqual({ path: 'src/a.ts', start: 3, end: 9 });
    expect(resolveRepoPath('README.md', 'src/a.ts#L4')).toEqual({ path: 'src/a.ts', start: 4, end: 4 });
    expect(resolveRepoPath('README.md', 'docs/x.md#install')).toEqual({ path: 'docs/x.md', start: null, end: null });
    expect(resolveRepoPath('README.md', 'my%20file.md?raw=1')).toEqual({ path: 'my file.md', start: null, end: null });
  });
  it('is null for links that leave the repo or climb above it', () => {
    for (const h of ['https://x.dev/a', 'mailto:a@b.c', '//cdn.x/a.png', '#usage', '../x.md', 'a/../../b', '', 'javascript:alert(1)'])
      expect(resolveRepoPath('README.md', h)).toBeNull();
  });
});

describe('isOutsideHref and repoImageType', () => {
  it('tells outside links apart and allows only images', () => {
    expect(isOutsideHref('https://a')).toBe(true);
    expect(isOutsideHref('docs/a.md')).toBe(false);
    expect(repoImageType('a/B.PNG')).toBe('image/png');
    expect(repoImageType('a.jpeg')).toBe('image/jpeg');
    expect(repoImageType('a.svg')).toBe('image/svg+xml');
    expect(repoImageType('a.html')).toBeNull();
  });
});
