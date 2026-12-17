import { describe, it, expect, afterEach } from 'vitest';
import { citation } from '@/lib/paper/cite';

const base = { published: '2017-06-12T17:57:34Z', title: 'Attention Is All You Need', arxivId: '1706.03762', version: 7 };
describe('citation', () => {
  it('uses et al. for more than 3 authors', () => {
    expect(citation({ ...base, authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit'] }))
      .toBe('Vaswani, Shazeer, Parmar et al. (2017). Attention Is All You Need. arXiv:1706.03762v7.');
  });
  it('two authors', () => {
    expect(citation({ authors: ['A Smith', 'B Lee'], published: '2024-01-01', title: 'T', arxivId: '2401.00001', version: 1 }))
      .toBe('Smith and Lee (2024). T. arXiv:2401.00001v1.');
  });
  it('three authors', () => {
    expect(citation({ authors: ['A Smith', 'B Lee', 'C Kim'], published: '2024-01-01', title: 'T', arxivId: '2401.00001', version: 1 }))
      .toBe('Smith, Lee and Kim (2024). T. arXiv:2401.00001v1.');
  });
});

describe('citation for a file paper', () => {
  const f = { published: '2019', title: 'Kernel Methods.', arxivId: '', version: 0, origin: 'file' as const, fileName: 'k.pdf', fetchedAt: new Date(2026, 11, 16, 12).getTime() };
  it('names the file and the day it was added, with no arXiv text', () => {
    expect(citation({ ...f, authors: ['Ada Lovelace', 'Alan Turing'] })).toBe('Kernel Methods. Lovelace and Turing. k.pdf, added 2026-12-16.');
  });
  it('leaves out the authors part when there are none', () => {
    expect(citation({ ...f, authors: [] })).toBe('Kernel Methods. k.pdf, added 2026-12-16.');
  });
});

describe('citation date is local', () => {
  const tz = process.env.TZ;
  afterEach(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  const f = { published: '2019', title: 'T', arxivId: '', version: 0, origin: 'file' as const, fileName: 'k.pdf', authors: [] };
  it('uses the local calendar day of fetchedAt, not UTC', () => {
    process.env.TZ = 'America/Los_Angeles'; // 2026-12-17 03:00 UTC is still the 16th here
    expect(citation({ ...f, fetchedAt: Date.UTC(2026, 11, 17, 3) })).toBe('T. k.pdf, added 2026-12-16.');
    process.env.TZ = 'Pacific/Auckland'; // 2026-12-16 20:00 UTC is already the 17th here
    expect(citation({ ...f, fetchedAt: Date.UTC(2026, 11, 16, 20) })).toBe('T. k.pdf, added 2026-12-17.');
  });
});
