import { describe, it, expect } from 'vitest';
import { PAPER_COACHING, PAPER_MAX_STEPS, PAPER_SYSTEM, TEACHER_SYSTEM, paperBlock, paperOutlineAgainPrompt, paperStartPrompt } from '@/lib/teacher/prompts';
import { parseOutline } from '@/lib/teacher/outline';
import type { Paper } from '@/lib/types';

const paper: Paper = { id: '1706.03762v7', arxivId: '1706.03762', version: 7, title: 'Attention Is All You Need',
  authors: ['Ashish Vaswani', 'Noam Shazeer'], published: '2017-06-12', abstract: 'a', url: 'u', hasSource: true, pages: 2, fetchedAt: 1 , origin: 'arxiv', fileName: null};

describe('paper prompts', () => {
  it('paperBlock with LaTeX source', () => {
    const b = paperBlock(paper, { source: 'SRC', pages: ['p1'] });
    expect(b.startsWith('<paper id="1706.03762v7" source="latex">\n')).toBe(true);
    expect(b).toContain('Vaswani and Shazeer (2017). Attention Is All You Need. arXiv:1706.03762v7.\nSRC');
    expect(b.endsWith('</paper>')).toBe(true);
  });
  it('paperBlock puts cap notes before </paper>', () => {
    const big = 'x'.repeat(200_000);
    const b = paperBlock(paper, { source: `${big}\n\\appendix\nA`, pages: [] });
    expect(b).toMatch(/\[[^\]\n]+\]\n<\/paper>$/);
  });
  it('paperBlock falls back to page text', () => {
    const b = paperBlock({ ...paper, hasSource: false }, { source: null, pages: ['one', 'two'] });
    expect(b).toContain('<paper id="1706.03762v7" source="pdf-text">');
    expect(b).toContain('one\n\n[page 2]\ntwo');
    expect(b).toContain('This copy is text extracted from the PDF; math and tables may be garbled. Send the student to the PDF for exact formulas.');
  });
  it('paperStartPrompt', () => {
    const p = paperStartPrompt(paper, { source: 'SRC', pages: [] });
    expect(p).toContain(paperBlock(paper, { source: 'SRC', pages: [] }));
    for (const s of ['Skim: ', 'Grasp: ', 'Dig in: ', '4 to 12 steps']) expect(p).toContain(s);
    expect(p.endsWith('Do not start teaching yet.')).toBe(true);
  });
  it('paperOutlineAgainPrompt', () => {
    expect(paperOutlineAgainPrompt(paper)).toContain('Attention Is All You Need');
    expect(paperOutlineAgainPrompt(paper)).toContain('```outline');
  });
  it('PAPER_COACHING', () => {
    expect(PAPER_COACHING).toContain('PAPER COACHING');
    for (const s of ['paper:"', 'paper:figure-N', 'paper:table-N', 'paper:pN', 'just explain', '<step-done n="K"/>']) expect(PAPER_COACHING).toContain(s);
    expect(PAPER_COACHING).toMatch(/side questions[^.]*HARD RULE|HARD RULE[^.]*side questions/i);
    expect(PAPER_SYSTEM).toBe(TEACHER_SYSTEM + '\n\n' + PAPER_COACHING);
  });
  it('parseOutline maxSteps', () => {
    const t = '```outline\n' + JSON.stringify(Array.from({ length: 15 }, (_, i) => `s${i}`)) + '\n```';
    expect(parseOutline(t)!.steps).toHaveLength(8);
    expect(parseOutline(t, PAPER_MAX_STEPS)!.steps).toHaveLength(12);
  });
});
