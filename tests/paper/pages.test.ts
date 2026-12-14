import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractPages } from '@/lib/paper/pages';

describe('extractPages', () => {
  it('returns one string per page', async () => {
    const pdf = new Uint8Array(fs.readFileSync(path.join(__dirname, '../fixtures/paper/tiny.pdf')));
    const pages = await extractPages(pdf);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain('1 Introduction');
    expect(pages[0]).toContain('We replace the softmax with a kernel.');
    expect(pages[1]).toContain('Figure 1: The model.');
  });
  it('rejects bytes that are not a PDF', async () => {
    await expect(extractPages(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });
});
