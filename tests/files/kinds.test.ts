import { describe, it, expect } from 'vitest';
import { fileKind, safeName, uniqueName } from '@/lib/files/kinds';

const b = (...n: number[]) => Buffer.from(n);
const ascii = (s: string) => Buffer.from(s, 'latin1');

describe('fileKind', () => {
  it('knows images and PDF by extension and magic bytes', () => {
    expect(fileKind('a.png', b(0x89, 0x50, 0x4e, 0x47, 0x0d))).toBe('image');
    expect(fileKind('a.JPG', b(0xff, 0xd8, 0xff, 0xe0))).toBe('image');
    expect(fileKind('a.jpeg', b(0xff, 0xd8, 0xff, 0xe0))).toBe('image');
    expect(fileKind('a.gif', ascii('GIF89a'))).toBe('image');
    expect(fileKind('a.webp', Buffer.concat([ascii('RIFF'), b(1, 2, 3, 4), ascii('WEBPVP8 ')]))).toBe('image');
    expect(fileKind('a.pdf', ascii('%PDF-1.7\n%'))).toBe('pdf');
  });

  it('rejects an image or PDF name whose bytes are not that type', () => {
    expect(fileKind('a.png', ascii('hello, not a png'))).toBeNull();
    expect(fileKind('a.pdf', ascii('plain text'))).toBeNull();
    expect(fileKind('a.webp', Buffer.concat([ascii('RIFF'), b(1, 2, 3, 4), ascii('WAVEfmt ')]))).toBeNull();
  });

  it('treats valid UTF-8 without NUL as text', () => {
    expect(fileKind('notes.md', Buffer.from('héllo 世界'))).toBe('text');
    expect(fileKind('Makefile', Buffer.from(''))).toBe('text');
  });

  it('keeps text cut mid-character at the end of the head', () => {
    const cut = Buffer.from('ab世界').subarray(0, -1);
    expect(fileKind('a.txt', cut)).toBe('text');
  });

  it('rejects NUL, invalid UTF-8 and binary bytes', () => {
    expect(fileKind('a.txt', b(0x61, 0x00, 0x62))).toBeNull();
    expect(fileKind('a.txt', b(0x61, 0xff, 0xfe, 0x62, 0x63, 0x64, 0x65))).toBeNull();
    expect(fileKind('a.bin', b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBeNull();
  });
});

describe('safeName', () => {
  it('keeps the base name only and strips leading dots', () => {
    expect(safeName('../../.env')).toBe('env');
    expect(safeName('/a/b/c.pdf')).toBe('c.pdf');
    expect(safeName('C:\\x\\y.txt')).toBe('y.txt');
  });

  it('strips control characters and returns null when nothing is left', () => {
    expect(safeName('a\u0000b\n.txt')).toBe('ab.txt');
    expect(safeName('...')).toBeNull();
    expect(safeName('')).toBeNull();
    expect(safeName('a/')).toBeNull();
    for (const n of [' ..', '. .', ' . ..', '.. ', ' . ', '\t..\n']) expect(safeName(n)).toBeNull();
    expect(safeName(' . .x')).toBe('x');
  });

  it('limits to 120 characters, keeping the extension', () => {
    const out = safeName('x'.repeat(300) + '.pdf')!;
    expect(out.length).toBe(120);
    expect(out.endsWith('.pdf')).toBe(true);
    expect(safeName('y'.repeat(300))!.length).toBe(120);
  });
});

describe('uniqueName', () => {
  it('adds (2), (3) before the extension', () => {
    expect(uniqueName('a.pdf', new Set())).toBe('a.pdf');
    expect(uniqueName('a.pdf', new Set(['a.pdf']))).toBe('a (2).pdf');
    expect(uniqueName('a.pdf', new Set(['a.pdf', 'a (2).pdf']))).toBe('a (3).pdf');
    expect(uniqueName('README', new Set(['README']))).toBe('README (2)');
  });

  it('compares lowercased with ignoreCase, keeping the name as given', () => {
    expect(uniqueName('a.pdf', new Set(['a.pdf']), { ignoreCase: true })).toBe('a (2).pdf');
    expect(uniqueName('A.PDF', new Set(['a.pdf', 'a (2).pdf']), { ignoreCase: true })).toBe('A (3).PDF');
    expect(uniqueName('A.pdf', new Set(['a.pdf']))).toBe('A.pdf');
  });

  it('keeps a numbered name within 120 characters', () => {
    const long = `${'x'.repeat(116)}.pdf`;
    const got = uniqueName(long, new Set([long]));
    expect(got).toHaveLength(120);
    expect(got.endsWith(' (2).pdf')).toBe(true);
    expect(safeName(got)).toBe(got);
  });
});
