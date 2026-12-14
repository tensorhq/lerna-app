import { describe, it, expect } from 'vitest';
import { unpackEprint, flattenLatex, capPaper } from '@/lib/paper/source';
import { makeTar, gz } from './makeTar';

describe('unpackEprint', () => {
  it('keeps tex and bbl from a tarball', () => {
    const r = unpackEprint(gz(makeTar([
      { name: 'main.tex', data: '\\documentclass{article}' },
      { name: 'refs.bbl', data: 'bib' },
      { name: 'fig.png', data: 'png' },
    ])));
    expect(r.kind).toBe('tex');
    if (r.kind === 'tex') expect(Object.keys(r.files).sort()).toEqual(['main.tex', 'refs.bbl']);
  });
  it('detects pdf', () => {
    expect(unpackEprint(gz('%PDF-1.5 stuff'))).toEqual({ kind: 'pdf' });
  });
  it('wraps a single tex file', () => {
    expect(unpackEprint(gz('\\documentclass{article}\nhi'))).toEqual({
      kind: 'tex', files: { 'main.tex': '\\documentclass{article}\nhi' },
    });
  });
  it('returns none for garbage', () => {
    expect(unpackEprint(Buffer.from('garbage bytes'))).toEqual({ kind: 'none' });
    expect(unpackEprint(gz('just text'))).toEqual({ kind: 'none' });
  });
});

describe('flattenLatex', () => {
  it('prefers documentclass + begin{document}', () => {
    const out = flattenLatex({
      'a.tex': '\\documentclass{article}\nA',
      'b.tex': '\\documentclass{article}\n\\begin{document}B\\end{document}',
    });
    expect(out).toContain('B');
    expect(out).not.toContain('\nA');
  });
  it('inlines input and include relative to root', () => {
    const out = flattenLatex({
      'main.tex': '\\documentclass{article}\\begin{document}\n\\input{sec/intro}\n\\include{sec/intro.tex}\n\\end{document}',
      'sec/intro.tex': 'INTRO',
    })!;
    expect(out.match(/INTRO/g)).toHaveLength(2);
    expect(out).not.toContain('\\input');
  });
  it('guards cycles', () => {
    const out = flattenLatex({
      'main.tex': '\\documentclass{article}\\input{a}',
      'a.tex': 'A\\input{main}',
    });
    expect(out).toContain('A');
  });
  it('stops at depth 10', () => {
    const files: Record<string, string> = { 'main.tex': '\\documentclass{article}\\input{f1}' };
    for (let i = 1; i <= 15; i++) files[`f${i}.tex`] = `L${i}\\input{f${i + 1}}`;
    const out = flattenLatex(files)!;
    expect(out).toContain('L10');
    expect(out).not.toContain('L12');
  });
  it('strips comments but keeps escaped percent', () => {
    const out = flattenLatex({ 'main.tex': '\\documentclass{article}\n50\\% done % secret\nnext' })!;
    expect(out).toContain('50\\% done');
    expect(out).not.toContain('secret');
    expect(out).toContain('next');
  });
  it('replaces bibliography with bbl', () => {
    const out = flattenLatex({
      'main.tex': '\\documentclass{article}\n\\bibliography{refs}\nend',
      'refs.bbl': '\\bibitem{x} Foo',
    })!;
    expect(out).toContain('\\bibitem{x} Foo');
    expect(out).not.toContain('\\bibliography{');
  });
  it('returns null without documentclass', () => {
    expect(flattenLatex({ 'a.tex': 'hi' })).toBeNull();
  });
});

describe('capPaper', () => {
  const bib = (n: number) => Array.from({ length: n }, (_, i) => `\\bibitem{k${i}} Ref${i}\n`).join('');
  it('leaves small text alone', () => {
    expect(capPaper('abc', 100)).toEqual({ text: 'abc', notes: [] });
  });
  it('drops appendix first', () => {
    const t = 'BODY\n\\appendix\n' + 'z'.repeat(500) + '\n\\begin{thebibliography}{9}\n\\bibitem{a} R\n\\end{thebibliography}\n\\end{document}';
    const r = capPaper(t, 200);
    expect(r.notes).toEqual(['Appendix omitted to fit.']);
    expect(r.text).not.toContain('zzz');
    expect(r.text).toContain('\\begin{thebibliography}');
    expect(r.text).toContain('BODY');
  });
  it('ignores \\appendixname in the preamble', () => {
    const t = '\\renewcommand{\\appendixname}{Appendix}\nBODYTEXT\n\\appendix\n' + 'z'.repeat(500) + '\n\\end{document}';
    const r = capPaper(t, 200);
    expect(r.text).toContain('BODYTEXT');
    expect(r.text).toContain('\\appendixname');
    expect(r.text).not.toContain('zzz');
  });
  it('appendix runs to end{document} when no bibliography', () => {
    const t = 'BODY\n\\appendix\n' + 'z'.repeat(500) + '\n\\end{document}';
    const r = capPaper(t, 100);
    expect(r.text).toContain('\\end{document}');
    expect(r.text).not.toContain('zzz');
  });
  it('shortens bibliography to 30', () => {
    const t = 'BODY\n' + bib(60);
    const r = capPaper(t, t.length - 50);
    expect(r.notes).toEqual(['Bibliography shortened to 30 entries.']);
    expect(r.text).toContain('Ref29');
    expect(r.text).not.toContain('Ref30');
  });
  it('truncates last', () => {
    const t = 'x'.repeat(1000);
    const r = capPaper(t, 100);
    expect(r.text.length).toBe(100);
    expect(r.notes).toEqual(['Truncated after 100 characters.']);
  });
  it('applies all three in order', () => {
    const t = 'B'.repeat(300) + '\n\\appendix\n' + 'a'.repeat(100) + '\n' + bib(40);
    const r = capPaper(t, 100);
    expect(r.notes).toEqual(['Appendix omitted to fit.', 'Bibliography shortened to 30 entries.', 'Truncated after 100 characters.']);
  });
  it('default max is 150000', () => {
    expect(capPaper('x'.repeat(150_001)).notes).toEqual(['Truncated after 150000 characters.']);
  });
});
