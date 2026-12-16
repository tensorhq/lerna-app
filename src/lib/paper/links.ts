// Pure (no node:* imports): shared by the server and the client.
import { splitFences } from '@/lib/client/text';

const QUOTED = /\]\(paper:(?:"([^"\n]*)"|“([^”\n]*)”)\)/g;
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/;
const INLINE_CODE = /(`[^`\n]*`)/g;

function encodePhrase(s: string): string {
  return encodeURIComponent(s.trim()).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));
}

/** Applies `fn` to the prose of `markdown`, leaving code (fenced, indented, inline) alone. */
export function mapProse(markdown: string, fn: (prose: string) => string, splitInline = true): string {
  return splitFences(markdown)
    .map(({ code, text }) => {
      if (code) return text;
      // CommonMark: a 4+-space/tab-indented line is code only after a blank line (or at the start) and
      // outside a list; nested list items and list continuations are indented too and stay prose.
      let inList = false;
      let inCode = false;
      let prevBlank = true;
      return text
        .split('\n')
        .map((line) => {
          if (!line.trim()) { prevBlank = true; return line; }
          const indented = /^(?: {4}|\t)/.test(line);
          const wasBlank = prevBlank;
          prevBlank = false;
          if (indented) {
            if (inCode || (wasBlank && !inList)) { inCode = true; return line; }
          } else {
            inCode = false;
            inList = LIST_MARKER.test(line);
          }
          if (!splitInline) return fn(line);
          return line
            .split(INLINE_CODE)
            .map((part, i) => (i % 2 === 1 ? part : fn(part)))
            .join('');
        })
        .join('\n');
    })
    .join('');
}

/** Rewrites `](paper:"phrase")` to `](paper:q/<encoded phrase>)`, leaving code (fenced, indented, inline) alone. */
export function paperLinkify(markdown: string): string {
  return mapProse(markdown, linkifyProse);
}

const linkifyProse = (s: string) => s.replace(QUOTED, (_m, a, b) => `](paper:q/${encodePhrase(a ?? b)})`);

/** Replaces `[text](paper:…)` links (quoted or not) with their plain text; code is left alone. */
export function stripPaperLinks(markdown: string): string {
  if (!markdown.includes('paper:')) return markdown;
  return mapProse(markdown, (line) => {
    const quoted = line.split(INLINE_CODE).map((part, i) => (i % 2 === 1 ? part : linkifyProse(part))).join('');
    return stripSchemeLinks(quoted, 'paper');
  }, false);
}

/**
 * Replaces `[text](scheme:…)` links with their text, in a line of prose. The text may contain inline code
 * (kept, backticks and all); a standalone inline code span is skipped, so code: text inside it stays.
 */
export function stripSchemeLinks(line: string, scheme: string): string {
  const re = new RegExp('(`[^`\\n]*`)|\\[((?:[^\\]\\n`]|`[^`\\n]*`)*)\\]\\(' + scheme + ':[^)\\s]*\\)', 'g');
  return line.replace(re, (m, code, text) => (code !== undefined ? m : text));
}

export function isPaperHref(href: string): boolean {
  return href.startsWith('paper:');
}
