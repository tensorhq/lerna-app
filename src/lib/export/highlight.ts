import { common, createLowlight } from 'lowlight';

/**
 * Syntax highlighting for code blocks in the exported book: the same highlighter (highlight.js through
 * lowlight, the common languages) the app uses on screen, turned into a fancyvrb `Verbatim` with
 * `commandchars`, colored with xcolor. The colors are defined in book.tex (`HIGHLIGHT_PREAMBLE`).
 */
const lowlight = createLowlight(common);

/** highlight.js token class (without `hljs-`) → color name. Tokens without a color stay plain text. */
const COLOR: Record<string, string> = {
  keyword: 'hlkeyword', 'selector-tag': 'hlkeyword', doctag: 'hlkeyword',
  string: 'hlstring', regexp: 'hlstring', 'selector-attr': 'hlstring', 'selector-pseudo': 'hlstring',
  comment: 'hlcomment', quote: 'hlcomment', meta: 'hlcomment',
  number: 'hlnumber', literal: 'hlnumber', symbol: 'hlnumber', attr: 'hlnumber', attribute: 'hlnumber', variable: 'hlnumber',
  title: 'hltitle', 'title.function': 'hltitle', 'title.class': 'hltitle', section: 'hltitle', 'selector-id': 'hltitle', 'selector-class': 'hltitle',
  built_in: 'hlbuiltin', type: 'hlbuiltin', 'title.class.inherited': 'hlbuiltin', name: 'hlbuiltin',
};

/** Print-friendly colors (GitHub's light theme), as `\definecolor` lines for book.tex. */
export const HIGHLIGHT_PREAMBLE = `\\usepackage{xcolor}
\\definecolor{hlkeyword}{HTML}{CF222E}
\\definecolor{hlstring}{HTML}{0A3069}
\\definecolor{hlcomment}{HTML}{6E7781}
\\definecolor{hlnumber}{HTML}{0550AE}
\\definecolor{hltitle}{HTML}{8250DF}
\\definecolor{hlbuiltin}{HTML}{953800}
% Literal \\ { } inside a highlighted Verbatim, where those three characters are commands.
\\newcommand{\\LBs}{\\char92}
\\newcommand{\\LOb}{\\char123}
\\newcommand{\\LCb}{\\char125}
`;

type Node = { type: string; value?: string; properties?: { className?: string[] }; children?: Node[] };

/** Escapes the characters `commandchars=\\\{\}` makes special. */
const esc = (s: string) => s.replace(/[\\{}]/g, (ch) => (ch === '\\' ? '\\LBs{}' : ch === '{' ? '\\LOb{}' : '\\LCb{}'));

/** The color for a token's classes (`hljs-title function_` → `title.function`), or null. */
function colorOf(classes: string[] | undefined): string | null {
  const names = (classes ?? []).map((c) => c.replace(/^hljs-/, '').replace(/_$/, ''));
  const key = names.join('.');
  return COLOR[key] ?? COLOR[names[0]] ?? null;
}

/**
 * Renders tokens as LaTeX. A command may not span lines inside Verbatim, so a colored token that does is
 * closed at each line end and reopened on the next line.
 */
function render(nodes: Node[], color: string | null): string {
  let out = '';
  for (const n of nodes) {
    if (n.type === 'text') {
      const text = n.value ?? '';
      out += text.split('\n').map((line) => (color && line ? `\\textcolor{${color}}{${esc(line)}}` : esc(line))).join('\n');
    } else if (n.children) {
      out += render(n.children, colorOf(n.properties?.className) ?? color);
    }
  }
  return out;
}

/**
 * A highlighted `Verbatim` for `code` in `lang`, or null when the language is missing or unknown (the
 * caller then writes plain Verbatim).
 */
export function highlightedVerbatim(code: string, lang: string | null | undefined): string | null {
  const name = lang?.trim().toLowerCase();
  if (!name || !lowlight.registered(name)) return null;
  const tree = lowlight.highlight(name, code) as unknown as Node;
  return `\\begin{Verbatim}[commandchars=\\\\\\{\\},fontsize=\\small,breaklines,breakanywhere]\n${render(tree.children ?? [], null)}\n\\end{Verbatim}\n\n`;
}
