import { escapeLatex, escapeUrl, mdToLatex, type LatexCtx } from './latex';
import { HIGHLIGHT_PREAMBLE } from './highlight';

/** One chapter (a lesson) as the export needs it; the shape the book chapters helper produces. */
export type BookChapterInput = {
  lessonId: string;
  title: string;
  sections: { stepId: string; title: string; body: string | null; margins: Record<string, string> }[];
  extras: { keyIdeas: string; review: string } | null;
  /** Side id → question text. */
  questions: Record<string, string>;
  /** Side id → 1-based pin number. */
  numbers: Record<string, number>;
  /** Side id → gist, the margin answer when the note has none. */
  gists?: Record<string, string | null>;
  /** Set for a lesson that reads a paper or a repo: its citation and "Paper/Codebase at a glance" open the chapter. */
  source?: { kind: 'paper' | 'repo'; citation: string; url: string; glance: string };
  createdAt?: number;
  updatedAt?: number;
};

export type BuildOpts = {
  /** `lerna://` in the desktop app, else `http://<host>`. */
  linkBase: string;
  /** Section keys (see `sectionKey`) whose math is set as text; `lessonId:@end` is a chapter's end matter. */
  asText?: Set<string>;
};

/** The section key of a chapter's end matter (key ideas and review questions). */
export const END_MATTER = '@end';

/** The section key of a paper or repo chapter's glance. */
export const GLANCE = '@glance';

/**
 * A section's key, "lessonId:stepId", as written in its `LERNA-SECTION` marker and used in `asText`.
 * Characters TeX would treat specially are replaced so the marker always prints verbatim.
 */
export function sectionKey(lessonId: string, stepId: string): string {
  return `${lessonId}:${stepId}`.replace(/[^A-Za-z0-9._:@-]/g, '_');
}

export function lessonLink(linkBase: string, lessonId: string, stepId: string): string {
  const q = `?step=${encodeURIComponent(stepId)}`;
  if (linkBase.startsWith('lerna:')) return `lerna://lesson/${encodeURIComponent(lessonId)}${q}`;
  return `${linkBase.replace(/\/+$/, '')}/lessons/${encodeURIComponent(lessonId)}${q}`;
}

/** Folder name for a book: its title in lowercase with non-alphanumerics as dashes, plus an id prefix. */
export function bookSlug(book: { id: string; title: string }): string {
  const base = book.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  const id = book.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
  return `${base || 'book'}-${id}`;
}


function dateRange(chapters: BookChapterInput[]): string {
  const from = chapters.map((c) => c.createdAt).filter((t): t is number => typeof t === 'number');
  const to = chapters.map((c) => c.updatedAt ?? c.createdAt).filter((t): t is number => typeof t === 'number');
  if (!from.length || !to.length) return '';
  const a = new Date(Math.min(...from));
  const b = new Date(Math.max(...to));
  const month = (d: Date) => d.toLocaleDateString('en-US', { month: 'long' });
  if (a.getFullYear() !== b.getFullYear()) return `${month(a)} ${a.getFullYear()} – ${month(b)} ${b.getFullYear()}`;
  if (a.getMonth() !== b.getMonth()) return `${month(a)} – ${month(b)} ${b.getFullYear()}`;
  return `${month(b)} ${b.getFullYear()}`;
}

function bookTex(title: string, dates: string, count: number): string {
  const inputs = Array.from({ length: count }, (_, i) => `\\input{chapters/${i + 1}}`).join('\n');
  return `\\documentclass{tufte-book}
\\usepackage{fontspec}
% Palatino-like text, as tufte-book sets without fontspec; loaded by file name from the Tectonic bundle.
\\setmainfont{texgyrepagella}[Extension=.otf,UprightFont=*-regular,BoldFont=*-bold,ItalicFont=*-italic,BoldItalicFont=*-bolditalic]
\\setsansfont{texgyreheros}[Extension=.otf,UprightFont=*-regular,BoldFont=*-bold,ItalicFont=*-italic,BoldItalicFont=*-bolditalic,Scale=MatchLowercase]
\\setmonofont{lmmono10}[Extension=.otf,UprightFont=*-regular,ItalicFont=*-italic,Scale=MatchLowercase]
\\usepackage{amsmath}
\\usepackage{amssymb}
\\usepackage{booktabs}
\\usepackage{fancyvrb}
\\usepackage{fvextra}
\\usepackage{tabularx}
\\usepackage{framed}
\\usepackage{hyperref}
${HIGHLIGHT_PREAMBLE}\\hypersetup{colorlinks=true,linkcolor=black,urlcolor=black}
% tufte-book letterspaces all-caps text with \\MakeTextUppercase, which current LaTeX rejects.
\\renewcommand{\\allcapsspacing}[1]{#1}
\\renewcommand{\\smallcapsspacing}[1]{#1}
\\title{${escapeLatex(title)}}
\\author{Lerna}
\\publisher{${escapeLatex(dates)}}
\\begin{document}
\\frontmatter
\\maketitle
\\tableofcontents
\\mainmatter
${inputs}
\\end{document}
`;
}

/** The title of a chapter's glance block. */
export const glanceTitle = (kind: 'paper' | 'repo') => (kind === 'repo' ? 'Codebase at a glance' : 'Paper at a glance');

function chapterTex(c: BookChapterInput, opts: BuildOpts): string {
  const out = [`\\chapter{${escapeLatex(c.title)}}`, ''];
  if (c.source) {
    const key = sectionKey(c.lessonId, GLANCE);
    out.push(
      `\\typeout{LERNA-SECTION ${key}}`,
      `\\section*{${glanceTitle(c.source.kind)}}`,
      c.source.url ? `\\href{${escapeUrl(c.source.url)}}{${escapeLatex(c.source.citation)}}` : escapeLatex(c.source.citation),
      '',
    );
    if (c.source.glance.trim()) out.push(mdToLatex(c.source.glance, { margins: {}, mathAsText: opts.asText?.has(key) }), '');
  }
  const written = c.sections.filter((s) => s.body !== null && s.body.trim() !== '');
  if (!written.length) out.push('\\emph{No notes yet.}', '');
  for (const s of written) {
    const margins: LatexCtx['margins'] = {};
    for (const [id, n] of Object.entries(c.numbers)) {
      margins[id] = { n, question: c.questions[id] ?? '', answer: s.margins[id] || c.gists?.[id] || '' };
    }
    const key = sectionKey(c.lessonId, s.stepId);
    const title = escapeLatex(s.title);
    // The optional argument is braced: a `]` in the title would otherwise end it early.
    out.push(
      `\\typeout{LERNA-SECTION ${key}}`,
      `\\section[{${title}}]{\\href{${escapeUrl(lessonLink(opts.linkBase, c.lessonId, s.stepId))}}{${title}}}`,
      '',
      mdToLatex(s.body!, { margins, mathAsText: opts.asText?.has(key) }),
      '',
    );
  }
  if (c.extras && (c.extras.keyIdeas.trim() || c.extras.review.trim())) {
    const key = sectionKey(c.lessonId, END_MATTER);
    const ctx: LatexCtx = { margins: {}, mathAsText: opts.asText?.has(key) };
    out.push(`\\typeout{LERNA-SECTION ${key}}`);
    if (c.extras.keyIdeas.trim()) {
      out.push('\\section*{Key ideas}', '\\begin{framed}', mdToLatex(c.extras.keyIdeas, ctx), '\\end{framed}', '');
    }
    if (c.extras.review.trim()) {
      const review = mdToLatex(c.extras.review, ctx);
      // Review questions are an enumerated list; wrap them when the Markdown wasn't one.
      out.push('\\section*{Review questions}', /^\\begin\{(enumerate|itemize)\}/.test(review) ? review : `\\begin{enumerate}\n\\item ${review}\n\\end{enumerate}`, '');
    }
  }
  return out.join('\n');
}

/** The LaTeX sources of a book: `book.tex` and one `chapters/<n>.tex` per lesson, in book order. */
export function buildBook(book: { title: string }, chapters: BookChapterInput[], opts: BuildOpts): { files: Record<string, string> } {
  const files: Record<string, string> = { 'book.tex': bookTex(book.title, dateRange(chapters), chapters.length) };
  chapters.forEach((c, i) => { files[`chapters/${i + 1}.tex`] = chapterTex(c, opts); });
  return { files };
}
