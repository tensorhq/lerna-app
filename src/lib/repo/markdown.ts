import { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize';
import { visit } from 'unist-util-visit';
export { repoImageType } from './images';

/** A file the code view can show formatted (Markdown) as well as as numbered source lines. */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdown|mkd)$/i.test(path);
}

/** True for hrefs that leave the repo: a scheme (`https:`, `mailto:`), protocol-relative (`//host`), or a bare `#fragment`. */
export function isOutsideHref(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//') || href.startsWith('#');
}

/**
 * A relative link or image path in the Markdown file `from`, as a path in the repo (GitHub's rules: relative to
 * the file's folder, a leading `/` from the repo root), with a `#L<a>[-L<b>]` line range when it has one.
 * Null when it leaves the repo (a URL, a `#fragment`) or climbs above its root.
 */
export function resolveRepoPath(from: string, href: string): { path: string; start: number | null; end: number | null } | null {
  if (!href || isOutsideHref(href)) return null;
  const hash = href.indexOf('#');
  const frag = hash < 0 ? '' : href.slice(hash + 1);
  let rel = hash < 0 ? href : href.slice(0, hash);
  const q = rel.indexOf('?');
  if (q >= 0) rel = rel.slice(0, q);
  try { rel = decodeURIComponent(rel); } catch { return null; }
  if (!rel) return null;
  const parts = rel.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  if (!parts.length) return null;
  const m = /^L(\d+)(?:-L(\d+))?$/.exec(frag);
  const start = m ? Number(m[1]) : null;
  const end = m ? Number(m[2] ?? m[1]) : null;
  return { path: parts.join('/'), start, end: start !== null && end !== null && end >= start ? end : start };
}

/** Elements that stand for lines of the source: selections and pins in the formatted view snap to them. */
export const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre', 'blockquote', 'tr', 'div', 'details', 'summary',
  'dt', 'dd', 'ul', 'ol', 'dl', 'table', 'thead', 'tbody', 'figure', 'figcaption', 'center',
]);

type El = { type: 'element'; tagName: string; properties?: Record<string, unknown>; position?: { start: { line: number }; end: { line: number } } };

/** Tags each block element with the source lines it came from (`data-ls` / `data-le`, 1-based, inclusive). */
export function rehypeSourceLines() {
  return (tree: unknown) => {
    visit(tree as never, 'element', (node: El) => {
      if (!BLOCK_TAGS.has(node.tagName) || !node.position) return;
      node.properties = { ...node.properties, dataLs: node.position.start.line, dataLe: node.position.end.line };
    });
  };
}

/**
 * GitHub-like HTML in Markdown, made safe: rehype-sanitize's GitHub schema (no script, style, event
 * handlers or `javascript:` URLs), plus the layout attributes READMEs lean on and the source-line tags.
 */
export const markdownSchema: SanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: 'md-',
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'dataLs', 'dataLe', 'align'],
    img: [...(defaultSchema.attributes?.img ?? []), 'width', 'height'],
  },
};
