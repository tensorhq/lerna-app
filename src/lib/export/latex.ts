import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Root, RootContent, Table } from 'mdast';
import { highlightedVerbatim } from './highlight';

export interface LatexCtx {
  margins: Record<string, { n: number; question: string; answer: string }>;
  mathAsText?: boolean;
}

// Internal: when `sink` is set, margin notes are collected there instead of emitted inline
// (\marginnote is illegal inside headings and tabular cells).
// `inCell`: inside a table cell, where `\\` would end the row.
type Ctx = LatexCtx & { sink?: string[]; inCell?: boolean };

const ESC: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '^': '\\^{}',
  _: '\\_',
  '%': '\\%',
  '~': '\\textasciitilde{}',
};

export function escapeLatex(s: string): string {
  return s.replace(/[\\{}$&#^_%~]/g, (ch) => ESC[ch]);
}

/**
 * A URL for `\href{...}`: `\`, `{` and `}` are percent-encoded (they would end or change the argument),
 * then `%`, `#` and `~` get a backslash, which hyperref removes. Shared by notes links and book headings.
 */
export function escapeUrl(u: string): string {
  return u
    .replace(/[\\{}]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/[%#~]/g, (ch) => '\\' + ch);
}

const SIDE_RE = /\{\{side:([^\s}]+)\}\}/g;

function text(s: string, ctx: Ctx): string {
  let out = '';
  let last = 0;
  for (const m of s.matchAll(SIDE_RE)) {
    out += escapeLatex(s.slice(last, m.index));
    const note = ctx.margins[m[1]];
    if (note) {
      const mn = `\\marginnote{\\textbf{${note.n}.} Q: ${flatMd(note.question, ctx)}\\\\{} ${flatMd(note.answer, ctx)}}`;
      if (ctx.sink) ctx.sink.push(mn);
      else out += mn;
    }
    last = m.index! + m[0].length;
  }
  return out + escapeLatex(s.slice(last));
}

function inline(nodes: RootContent[], ctx: Ctx): string {
  return nodes.map((n) => node(n, ctx)).join('');
}

function kids(n: unknown): RootContent[] {
  return ((n as { children?: RootContent[] }).children ?? []) as RootContent[];
}

/** A node's visible text, to size table columns. */
function plain(n: unknown): string {
  const any = n as { value?: string; children?: unknown[] };
  if (typeof any.value === 'string') return any.value;
  return (any.children ?? []).map(plain).join('');
}

// A table whose widest cells add up to more than this many characters wraps within the line width.
const WIDE_TABLE = 48;
// Roughly how many characters of table text fit across the line width.
const LINE_CHARS = 60;

function table(t: Table, outer: Ctx): string {
  const sink: string[] = outer.sink ?? [];
  const ctx: Ctx = { ...outer, sink, inCell: true };
  const cols = Math.max(1, ...t.children.map((r) => r.children.length));
  // GFM doesn't pad short rows; missing cells are empty so every row has `cols` cells.
  const row = (r: Table['children'][number]) =>
    Array.from({ length: cols }, (_, i) => (r.children[i] ? inline(kids(r.children[i]), ctx) : '')).join(' & ') + ' \\\\';
  const cells = Array.from({ length: cols }, (_, i) => t.children.map((r) => (r.children[i] ? plain(r.children[i]) : '')));
  const widest = cells.map((col) => Math.max(1, ...col.map((c) => c.length)));
  const total = widest.reduce((a, b) => a + b, 0);
  let begin = `\\begin{tabular}{${'l'.repeat(cols)}}`;
  let end = '\\end{tabular}';
  if (total > WIDE_TABLE) {
    // tabularx X columns, ragged right, sized by their widest cell (the factors sum to `cols`), but
    // never narrower than their longest word.
    const word = cells.map((col) => Math.max(1, ...col.flatMap((c) => c.split(/\s+/)).map((w) => w.length)));
    const weights = widest.map((w, i) => Math.max(w / total, (word[i] + 2) / LINE_CHARS));
    const sum = weights.reduce((a, b) => a + b, 0);
    const spec = weights
      .map((w) => `>{\\hsize=${((w / sum) * cols).toFixed(3)}\\hsize\\raggedright\\arraybackslash}X`)
      .join('');
    begin = `\\begin{tabularx}{\\linewidth}{${spec}}`;
    end = '\\end{tabularx}';
  }
  const [head, ...body] = t.children;
  const lines = [begin, '\\toprule'];
  if (head) lines.push(row(head), '\\midrule');
  body.forEach((r) => lines.push(row(r)));
  lines.push('\\bottomrule', end);
  if (!outer.sink && sink.length) lines.push(sink.join(''));
  return lines.join('\n');
}

function node(n: RootContent, ctx: Ctx): string {
  switch (n.type) {
    case 'text':
      return text(n.value, ctx);
    case 'paragraph':
      return inline(n.children, ctx) + '\n\n';
    case 'heading': {
      const sink: string[] = ctx.sink ?? [];
      const body = inline(n.children, { ...ctx, sink });
      const cmd = n.depth <= 2 ? `\\subsection*{${body}}` : `\\paragraph{${body}}`;
      return cmd + (ctx.sink ? '' : sink.join('')) + '\n\n';
    }
    case 'strong':
      return `\\textbf{${inline(n.children, ctx)}}`;
    case 'emphasis':
      return `\\emph{${inline(n.children, ctx)}}`;
    case 'delete':
      return inline(n.children, ctx);
    case 'inlineCode':
      return `\\texttt{${escapeLatex(n.value)}}`;
    case 'link':
      if (n.url.startsWith('paper:') || n.url.startsWith('code:')) return inline(n.children, ctx);
      return `\\href{${escapeUrl(n.url)}}{${inline(n.children, ctx)}}`;
    case 'break':
      return ctx.inCell ? ' ' : '\\\\{}\n';
    case 'list': {
      const env = n.ordered ? 'enumerate' : 'itemize';
      const items = n.children.map((li) => '\\item{} ' + inline(kids(li), ctx).trim()).join('\n');
      return `\\begin{${env}}\n${items}\n\\end{${env}}\n\n`;
    }
    case 'blockquote':
      return `\\begin{quote}\n${inline(n.children, ctx).trim()}\n\\end{quote}\n\n`;
    case 'code': {
      const highlighted = highlightedVerbatim(n.value, n.lang);
      if (highlighted) return highlighted;
      // Break any \end{Verbatim} line so it cannot terminate the environment early.
      const safe = n.value.replace(/\\end(\s*)\{Verbatim\}/g, '\\end $1{Verbatim}');
      return `\\begin{Verbatim}[fontsize=\\small,breaklines,breakanywhere]\n${safe}\n\\end{Verbatim}\n\n`;
    }
    case 'thematicBreak':
      return '\\bigskip\n\n';
    case 'table':
      return table(n, ctx) + '\n\n';
    case 'inlineMath':
      return ctx.mathAsText ? `\\texttt{${escapeLatex(n.value)}}` : `$${n.value}$`;
    case 'math':
      return ctx.mathAsText
        ? `\\begin{quote}\\texttt{${escapeLatex(n.value)}}\\end{quote}\n\n`
        : `\\[${n.value}\\]\n\n`;
    case 'image':
      return escapeLatex(n.alt ?? '');
    case 'html':
      return escapeLatex(n.value);
    case 'footnoteDefinition':
    case 'definition':
    case 'yaml':
      return '';
    default: {
      const any = n as { value?: string; children?: RootContent[] };
      if (any.children) return inline(any.children, ctx);
      if (typeof any.value === 'string') return escapeLatex(any.value);
      return '';
    }
  }
}

const parse = (md: string) => unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(md) as Root;

/** A block node as one run of inline text: no environments, paragraphs or line breaks. */
function flatBlock(n: RootContent, ctx: Ctx): string {
  switch (n.type) {
    case 'paragraph':
      return inline(n.children, ctx);
    case 'heading':
      return `\\textbf{${inline(n.children, ctx)}}`;
    case 'list':
      return n.children.map((li) => kids(li).map((c) => flatBlock(c, ctx)).join(' ')).join('; ');
    case 'blockquote':
      return kids(n).map((c) => flatBlock(c, ctx)).join(' ');
    case 'code':
      return `\\texttt{${escapeLatex(n.value.replace(/\s*\n\s*/g, ' '))}}`;
    case 'math':
      return node({ type: 'inlineMath', value: n.value.replace(/\s*\n\s*/g, ' ').trim() }, ctx);
    case 'table':
      return n.children.map((r) => r.children.map((c) => inline(kids(c), ctx)).join(', ')).join('; ');
    case 'thematicBreak':
      return '';
    default:
      return node(n, ctx);
  }
}

/**
 * Markdown as inline LaTeX for a margin note: inline code, emphasis, links and math are kept; block
 * constructs are flattened so the result is valid inside `\\marginnote{…}`. Nested side tokens drop.
 */
function flatMd(md: string, outer: Ctx): string {
  const ctx: Ctx = { margins: {}, mathAsText: outer.mathAsText };
  try {
    return parse(md).children.map((n) => flatBlock(n, ctx)).filter(Boolean).join(' ')
      .replace(/\\\\\{\}\n/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
  } catch (err) {
    console.error('mdToLatex: margin note conversion failed; using escaped Markdown instead', err);
    return escapeLatex(md);
  }
}

export function mdToLatex(md: string, ctx: Ctx): string {
  try {
    const tree = parse(md);
    return inline(tree.children, ctx).trim();
  } catch (err) {
    console.error('mdToLatex: conversion failed; using escaped Markdown instead', err);
    return escapeLatex(md);
  }
}
