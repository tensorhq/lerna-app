import { describe, it, expect } from 'vitest';
import { buildBook, bookSlug, lessonLink, type BookChapterInput } from '@/lib/export/book';
import { fixtureBook, fixtureChapters } from '../fixtures/book';

const ch = (lessonId: string, title: string, body: string, stepId = 's1'): BookChapterInput => ({
  lessonId, title,
  sections: [{ stepId, title: `${title} step`, body, margins: {} }],
  extras: null, questions: {}, numbers: {},
});

describe('buildBook', () => {
  it('emits book.tex with the tufte-book class, packages, title page and contents', () => {
    const { files } = buildBook(fixtureBook, fixtureChapters, { linkBase: 'lerna://' });
    const tex = files['book.tex'];
    expect(tex).toContain('\\documentclass{tufte-book}');
    for (const p of ['booktabs', 'fancyvrb', 'fvextra', 'tabularx', 'hyperref', 'amsmath', 'amssymb', 'xcolor']) expect(tex).toContain(`\\usepackage{${p}}`);
    expect(tex).toContain('\\setmainfont{texgyrepagella}');
    expect(tex).toContain('\\title{Linear Algebra — Notes \\& Sketches [v2]}');
    expect(tex).toContain('\\maketitle');
    expect(tex).toContain('\\tableofcontents');
    expect(tex).toContain('March – December 2026');
  });

  it('emits a chapter file per lesson, in book order, with section markers and back links', () => {
    const chapters = [ch('L2', 'Second', 'two'), ch('L1', 'First', 'one', 'a b')];
    const { files } = buildBook({ title: 'B' }, chapters, { linkBase: 'http://127.0.0.1:3000' });
    expect(Object.keys(files).sort()).toEqual(['book.tex', 'chapters/1.tex', 'chapters/2.tex']);
    for (const name of ['hlkeyword', 'hlstring', 'hlcomment']) expect(files['book.tex']).toContain(`\\definecolor{${name}}`);
    expect(files['book.tex']).toContain('\\newcommand{\\LBs}');
    const book = files['book.tex'];
    expect(book.indexOf('\\input{chapters/1}')).toBeLessThan(book.indexOf('\\input{chapters/2}'));
    expect(files['chapters/1.tex']).toContain('\\chapter{Second}');
    expect(files['chapters/2.tex']).toContain('\\chapter{First}');
    const c2 = files['chapters/2.tex'];
    const marker = c2.indexOf('\\typeout{LERNA-SECTION L1:a_b}');
    expect(marker).toBeGreaterThan(-1);
    expect(c2.indexOf('\\section')).toBeGreaterThan(marker);
    expect(c2).toContain('\\href{http://127.0.0.1:3000/lessons/L1?step=a\\%20b}{First step}');
    const desktop = buildBook({ title: 'B' }, chapters, { linkBase: 'lerna://' }).files['chapters/1.tex'];
    expect(desktop).toContain('\\href{lerna://lesson/L2?step=s1}{Second step}');
  });

  it('renders bodies, margin notes (answer, else the gist), key ideas box and review questions', () => {
    const { files } = buildBook(fixtureBook, fixtureChapters, { linkBase: 'lerna://' });
    const c = files['chapters/1.tex'];
    expect(c).toContain('\\marginnote{\\textbf{1.} Q: Why is the norm a square root?\\\\{} The norm is the square root of $v \\cdot v$.}');
    expect(c).toContain('\\marginnote{\\textbf{2.} Q: Where does the 50\\% come from?\\\\{} It is an estimate for small n.}');
    expect(c).toContain('\\begin{tabular}');
    expect(c).toContain('\\begin{Verbatim}');
    expect(c).toContain('$\\langle u, v \\rangle = \\sum_i u_i v_i$');
    expect(c).not.toContain('Not taught yet');
    expect(c).toMatch(/Key ideas[\s\S]*\\begin\{framed\}[\s\S]*\\end\{framed\}/);
    expect(c).toMatch(/Review questions[\s\S]*\\begin\{enumerate\}/);
    expect(c).toContain('\\typeout{LERNA-SECTION lesson-la:@end}');
  });

  it('asText turns only that section’s math into text', () => {
    const chapters = [ch('L', 'C', 'bad $\\foo x$', 's1'), ch('M', 'D', 'good $y^2$', 's2')];
    const { files } = buildBook({ title: 'B' }, chapters, { linkBase: 'lerna://', asText: new Set(['L:s1']) });
    expect(files['chapters/1.tex']).toContain('\\texttt{\\textbackslash{}foo x}');
    expect(files['chapters/1.tex']).not.toContain('$\\foo x$');
    expect(files['chapters/2.tex']).toContain('$y^2$');
  });

  it('brackets in titles cannot end an optional argument early', () => {
    const c = { ...ch('L', 'Lesson [draft]', 'x'), sections: [{ stepId: 's', title: 'Arrays a[i] and b', body: 'x', margins: {} }] };
    const { files } = buildBook({ title: 'Book [v2]' }, [c], { linkBase: 'lerna://' });
    expect(files['chapters/1.tex']).toContain('\\section[{Arrays a[i] and b}]{');
    expect(files['chapters/1.tex']).toContain('\\chapter{Lesson [draft]}');
    expect(files['book.tex']).toContain('\\title{Book [v2]}');
  });

  it('says so when a chapter has no notes', () => {
    const { files } = buildBook({ title: 'B' }, [{ ...ch('L', 'C', ''), sections: [] }], { linkBase: 'lerna://' });
    expect(files['chapters/1.tex']).toContain('No notes yet.');
  });
});

describe('helpers', () => {
  it('bookSlug lowercases, dashes non-alphanumerics, trims, and adds an id suffix', () => {
    expect(bookSlug({ id: '3f2b1c9e-aaaa', title: '  Deep Learning: Part 2! ' })).toBe('deep-learning-part-2-3f2b1c9e');
    expect(bookSlug({ id: 'abcdef12-x', title: '日本語' })).toBe('book-abcdef12');
  });
  it('lessonLink', () => {
    expect(lessonLink('lerna://', 'L', 's 1')).toBe('lerna://lesson/L?step=s%201');
    expect(lessonLink('http://127.0.0.1:4000', 'L', 's')).toBe('http://127.0.0.1:4000/lessons/L?step=s');
  });
});

describe('chapterTex with a paper', () => {
  const paper = { kind: 'paper' as const, citation: 'Vaswani (2017). Attention & more. arXiv:1706.03762v7.', url: 'https://arxiv.org/abs/1706.03762v7', glance: '**Problem:** long sequences.' };
  const tex = (c: BookChapterInput) => buildBook({ title: 'B' }, [c], { linkBase: 'lerna://' }).files['chapters/1.tex'];

  it('puts the glance right after the chapter heading, before the first step', () => {
    const t = tex({ ...ch('L1', 'First', 'one'), source: paper });
    const at = (x: string) => t.indexOf(x);
    expect(at('\\section*{Paper at a glance}')).toBeGreaterThan(at('\\chapter{First}'));
    expect(t).toContain('\\href{https://arxiv.org/abs/1706.03762v7}{Vaswani (2017). Attention \\& more. arXiv:1706.03762v7.}');
    expect(t).toContain('\\textbf{Problem:}');
    expect(at('\\textbf{Problem:}')).toBeLessThan(at('\\typeout{LERNA-SECTION L1:s1}'));
    expect(at('\\section*{Paper at a glance}')).toBeLessThan(at('\\section['));
  });
  it('without a glance still cites the paper; without paper, unchanged', () => {
    const t = tex({ ...ch('L1', 'First', 'one'), source: { ...paper, glance: '' } });
    expect(t).toContain('\\section*{Paper at a glance}');
    expect(t).toContain('Attention \\& more');
    expect(tex(ch('L1', 'First', 'one'))).not.toContain('Paper at a glance');
    expect(tex({ ...ch('L1', 'First', 'one'), source: undefined })).toBe(tex(ch('L1', 'First', 'one')));
  });
});

describe('chapterTex with a repo', () => {
  const source = { kind: 'repo' as const, citation: 'a/b at 0123456789ab', url: 'https://github.com/a/b/tree/0123456789abcdef', glance: '**What it does:** serves & caches.' };
  const tex = (c: BookChapterInput) => buildBook({ title: 'B' }, [c], { linkBase: 'lerna://' }).files['chapters/1.tex'];

  it('opens the chapter with the citation and a Codebase at a glance section', () => {
    const t = tex({ ...ch('L1', 'First', 'one'), source });
    const at = (x: string) => t.indexOf(x);
    expect(t).toContain('\\section*{Codebase at a glance}');
    expect(t).not.toContain('Paper at a glance');
    expect(t).toContain('\\href{https://github.com/a/b/tree/0123456789abcdef}{a/b at 0123456789ab}');
    expect(t).toContain('\\textbf{What it does:}');
    expect(at('\\section*{Codebase at a glance}')).toBeGreaterThan(at('\\chapter{First}'));
    expect(at('\\textbf{What it does:}')).toBeLessThan(at('\\typeout{LERNA-SECTION L1:s1}'));
  });
  it('writes code: links as plain text, with no code: href', () => {
    const t = tex({ ...ch('L1', 'First', 'See [the server](code:src/server.ts#L1-L9).'), source });
    expect(t).not.toContain('code:');
    expect(t).toContain('the server');
  });
});
