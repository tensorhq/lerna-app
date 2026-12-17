import { describe, it, expect } from 'vitest';
import { looksLikePdfPath } from '@/lib/files/pdfPath';

describe('looksLikePdfPath', () => {
  it.each([
    '/Users/me/paper.pdf',
    '  /Users/me/Paper.PDF  ',
    '~/papers/a.pdf',
    'file:///Users/me/a.pdf',
    '"/Users/me/my paper.pdf"',
    "'/Users/me/my paper.pdf'",
    '/Users/me/my\\ paper.pdf',
  ])('accepts %s', (t) => expect(looksLikePdfPath(t)).toBe(true));

  it.each([
    '',
    'paper.pdf',
    '/Users/me/notes.txt',
    '/Users/me/a.pdf\n/Users/me/b.pdf',
    'read /Users/me/a.pdf',
    'https://example.com/a.pdf',
    '1706.03762',
  ])('rejects %j', (t) => expect(looksLikePdfPath(t)).toBe(false));
});
