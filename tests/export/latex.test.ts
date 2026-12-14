import { describe, it, expect, vi } from 'vitest';
import { mdToLatex } from '@/lib/export/latex';

const ctx = { margins: { a: { n: 1, question: 'Why & how?', answer: '50% of $x_1$' } } };
const c = (md: string, extra = {}) => mdToLatex(md, { ...ctx, ...extra });

describe('mdToLatex', () => {
  it('escapes specials', () => {
    const out = c('a & b % c $ d _ e { f } g ~ h ^ i \\ j # k');
    expect(out).toContain('\\&');
    expect(out).toContain('\\%');
    expect(out).toContain('\\$');
    expect(out).toContain('\\_');
    expect(out).toContain('\\{');
    expect(out).toContain('\\}');
    expect(out).toContain('\\textasciitilde{}');
    expect(out).toContain('\\^{}');
    expect(out).toContain('\\textbackslash{}');
    expect(out).toContain('\\#');
  });
  it('headings never become section', () => {
    expect(c('## Hi')).toContain('\\subsection*{Hi}');
    expect(c('# Hi')).toContain('\\subsection*{Hi}');
    expect(c('#### Deep')).toContain('\\paragraph{Deep}');
    expect(c('# A\n\n### B')).not.toMatch(/\\section/);
  });
  it('inline formatting', () => {
    expect(c('**b** *i*')).toContain('\\textbf{b} \\emph{i}');
    expect(c('`a_b%`')).toContain('\\texttt{a\\_b\\%}');
    expect(c('[x](http://a.com/p%20q#f)')).toContain('\\href{http://a.com/p\\%20q\\#f}{x}');
    // Braces, backslashes and tildes would break or change the URL argument.
    expect(c('[x](http://a.com/~u/{a}\\b)')).toContain('\\href{http://a.com/\\~u/\\%7Ba\\%7D\\%5Cb}{x}');
  });
  it('lists', () => {
    const b = c('- one\n- two');
    expect(b).toContain('\\begin{itemize}');
    expect(b).toContain('\\item{} one');
    const n = c('1. one\n2. two');
    expect(n).toContain('\\begin{enumerate}');
    expect(n).toContain('\\end{enumerate}');
  });
  it('code blocks verbatim, safe against end marker', () => {
    const out = c('```\nx_1 = {a} & 2\n```');
    expect(out).toContain('\\begin{Verbatim}[fontsize=\\small,breaklines,breakanywhere]\nx_1 = {a} & 2\n\\end{Verbatim}');
    const evil = c('```\n\\end{Verbatim}\nboom\n```');
    expect(evil.match(/\\end\{Verbatim\}/g)).toHaveLength(1);
    expect(evil).toContain('boom');
  });
  it('highlights code blocks in a known language, with backslashes and braces escaped', () => {
    const out = c('```python\ndef f(x):\n    return {"a": "\\\\n"}  # note\n```');
    expect(out).toContain('\\begin{Verbatim}[commandchars=\\\\\\{\\},fontsize=\\small,breaklines,breakanywhere]');
    expect(out).toContain('\\textcolor{hlkeyword}{def}');
    expect(out).toContain('\\textcolor{hlcomment}{# note}');
    expect(out).toContain('\\textcolor{hlstring}{"\\LBs{}\\LBs{}n"}');
    expect(out).toContain('\\LOb{}');
    expect(out).toContain('\\LCb{}');
    // No raw brace or backslash is left outside a command: every line's braces balance.
    const body = out.split('\n').slice(1, -3);
    for (const line of body) expect((line.match(/\{/g) ?? []).length).toBe((line.match(/\}/g) ?? []).length);
  });
  it('keeps a colored token that spans lines on each line', () => {
    const out = c('```python\ns = """one\ntwo"""\n```');
    expect(out).toContain('\\textcolor{hlstring}{"""one}\n\\textcolor{hlstring}{two"""}');
  });
  it('leaves code blocks with no language or an unknown one plain', () => {
    expect(c('```\nx = {1}\n```')).not.toContain('commandchars');
    expect(c('```nosuchlang\nx = {1}\n```')).toContain('\\begin{Verbatim}[fontsize=\\small,breaklines,breakanywhere]\nx = {1}\n\\end{Verbatim}');
  });
  it('tables', () => {
    const out = c('| a | b |\n|---|---|\n| 1 | **2** |');
    expect(out).toContain('\\begin{tabular}{ll}');
    expect(out).toContain('\\toprule');
    expect(out).toContain('a & b \\\\');
    expect(out).toContain('\\midrule');
    expect(out).toContain('1 & \\textbf{2} \\\\');
    expect(out).toContain('\\bottomrule');
    expect(out).toContain('\\end{tabular}');
  });
  it('math', () => {
    expect(c('see $x^2$ here')).toContain('$x^2$');
    expect(c('$$\n\\sum\n$$')).toContain('\\[\\sum\\]');
    const t = c('see $x_1^2$', { mathAsText: true });
    expect(t).toContain('\\texttt{x\\_1\\^{}2}');
    expect(t).not.toContain('$x');
  });
  it('side tokens', () => {
    expect(c('Hello{{side:a}} there')).toContain(
      '\\marginnote{\\textbf{1.} Q: Why \\& how?\\\\{} 50\\% of $x_1$}',
    );
    const gone = c('Hello{{side:zzz}} there');
    expect(gone).not.toContain('marginnote');
    expect(gone).not.toContain('side');
    expect(c('A {{side:a}} B {{side:a}}').match(/marginnote/g)).toHaveLength(2);
  });
  it('list items and line breaks cannot swallow a leading [ as an optional argument', () => {
    expect(c('- [1] first')).toContain('\\item{} [1] first');
    expect(c('a  \n[b]')).toContain('\\\\{}');
  });
  it('wide tables wrap within the line width; narrow ones stay compact', () => {
    const long = 'a long cell that keeps going and going well past what one narrow column could hold';
    const out = c(`| Thing | Description |\n|---|---|\n| x | ${long} |`);
    expect(out).toContain('\\begin{tabularx}{\\linewidth}');
    expect(out).toContain('\\raggedright\\arraybackslash}X');
    expect(out).toMatch(/\\hsize=0\.\d+\\hsize[^]*\\hsize=1\.\d+\\hsize/);
    expect(out).toContain('\\toprule');
    expect(out).toContain('\\end{tabularx}');
    expect(c('| a | b |\n|---|---|\n| 1 | 2 |')).toContain('\\begin{tabular}{ll}');
  });
  it('ragged tables: short rows are padded to the column count (narrow and wide)', () => {
    const narrow = c('| a | b |\n|--|--|\n| 1 |\n\nafter **bold**');
    expect(narrow).toContain('\\begin{tabular}{ll}');
    expect(narrow).toContain('1 &  \\\\');
    expect(narrow).toContain('after \\textbf{bold}');
    const long = 'a long cell that keeps going and going well past what one narrow column could hold';
    const wide = c(`| a | b | c |\n|--|--|--|\n| ${long} |\n| x | y |`);
    expect(wide).toContain('\\begin{tabularx}');
    expect(wide).toContain(`${long} &  &  \\\\`);
    expect(wide).toContain('x & y &  \\\\');
  });
  it('logs when it falls back to escaped Markdown', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const margins = new Proxy({}, { get() { throw new Error('boom'); } });
    expect(mdToLatex('a_b{{side:a}}', { margins })).toBe('a\\_b\\{\\{side:a\\}\\}');
    expect(spy).toHaveBeenCalledOnce();
    expect(String(spy.mock.calls[0][0])).toContain('mdToLatex');
    spy.mockRestore();
  });
  it('degrades unknown nodes without throwing', () => {
    expect(() => c('<div>hi</div>\n\n![alt](x.png)\n\nnote[^1]\n\n[^1]: fn')).not.toThrow();
    expect(c('![alt](x.png)')).toContain('alt');
    expect(c('')).toBe('');
  });
});

describe('margin note text is inline Markdown', () => {
  const note = (question: string, answer: string) =>
    mdToLatex('x{{side:a}}', { margins: { a: { n: 3, question, answer } } });
  it('renders inline code, emphasis and math', () => {
    const out = note('Why `float32`?', 'Use *half* the memory: $2^{16}$ and **fast**.');
    expect(out).toContain('Q: Why \\texttt{float32}?');
    expect(out).toContain('Use \\emph{half} the memory: $2^{16}$ and \\textbf{fast}.');
  });
  it('flattens block constructs so the note stays valid in \\marginnote', () => {
    const out = note('Q', 'First para.\n\n- one\n- two\n\n```\ncode {x}\n```\n\n$$\ny=1\n$$\n\n## Head');
    expect(out).not.toMatch(/\\begin\{(itemize|Verbatim|enumerate)\}|\\\[|\\subsection/);
    expect(out).toContain('First para.');
    expect(out).toContain('one; two');
    expect(out).toContain('\\texttt{code \\{x\\}}');
    expect(out).toContain('$y=1$');
    expect(out).toContain('\\textbf{Head}');
    expect(out).not.toContain('\n\n');
  });
  it('math as text applies to notes too', () => {
    expect(mdToLatex('x{{side:a}}', { margins: { a: { n: 1, question: 'Q', answer: '$\\foo$' } }, mathAsText: true }))
      .toContain('\\texttt{\\textbackslash{}foo}');
  });
});

describe('margin notes in restricted contexts', () => {
  const ctx2 = { margins: { a: { n: 1, question: 'Q', answer: 'A' } } };
  it('heading: note emitted after, not inside, the argument', () => {
    const out = mdToLatex('### Title{{side:a}} more', ctx2);
    expect(out).toMatch(/^\\paragraph\{Title more\}\\marginnote\{/);
    const h = mdToLatex('## T{{side:a}}', ctx2);
    expect(h).toMatch(/^\\subsection\*\{T\}\\marginnote\{/);
  });
  it('table: note emitted after \\end{tabular}', () => {
    const out = mdToLatex('| a | b |\n|---|---|\n| 1{{side:a}} | 2 |', ctx2);
    const end = out.indexOf('\\end{tabular}');
    expect(out.indexOf('\\marginnote')).toBeGreaterThan(end);
    expect(out.slice(0, end)).not.toContain('marginnote');
    expect(out).toContain('1 & 2 \\\\');
  });
  it('renders paper: links as plain text', () => {
    const out = c('See [Figure 2](paper:figure-2) and [§3](paper:q/we%20replace).');
    expect(out).toContain('See Figure 2 and §3');
    expect(out).not.toContain('\\href');
  });
});
