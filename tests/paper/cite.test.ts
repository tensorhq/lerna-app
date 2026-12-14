import { describe, it, expect } from 'vitest';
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
