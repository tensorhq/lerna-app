import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { createPaperFetcher } from '@/lib/paper/fetch';
import { readPaperText } from '@/lib/paper/store';
import { sectionAt } from '@/lib/paper/quote';

// Opt-in: hits real arXiv. Run with LERNA_REAL_ARXIV=1.
describe.skipIf(process.env.LERNA_REAL_ARXIV !== '1')('real arXiv', () => {
  it('downloads 1706.03762v7 with source and finds numbered headings', async () => {
    const prev = process.env.LERNA_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-real-'));
    process.env.LERNA_HOME = home;
    try {
      const paper = await createPaperFetcher({ repo: createRepo(openDb(':memory:')) }).get('1706.03762v7');
      expect(paper.hasSource).toBe(true);
      expect(paper.pages).toBeGreaterThan(10);
      const { pages } = readPaperText(paper.id)!;
      if (process.env.LERNA_REAL_DUMP) fs.writeFileSync(process.env.LERNA_REAL_DUMP, JSON.stringify(pages));
      let found: string | null = null;
      for (const p of [2, 3, 4]) {
        for (let off = 0; off < pages[p - 1].length; off += 20) {
          const s = sectionAt(pages, p, off);
          if (s && /^\d+(\.\d+)*\s/.test(String(s))) { found = String(s); break; }
        }
        if (found) break;
      }
      expect(found).not.toBeNull();
    } finally {
      if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 180_000);
});
