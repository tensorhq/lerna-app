// Pure (no node:* imports): shared by the server and the client.
import { mapProse } from '@/lib/paper/links';

export type CodeTarget = { path: string; start: number | null; end: number | null };

const FRAGMENT = /^L(\d+)(?:-L(\d+))?$/;
const CODE_LINK = /\[([^\]\n]*)\]\(code:[^)\s]*\)/g;

export function isCodeHref(href: string): boolean {
  return href.startsWith('code:');
}

/** `code:src/a.ts`, `code:src/a.ts#L4`, `code:src/a.ts#L4-L9` → a target; anything unsafe or malformed → null. A single `#L4` is the range 4–4. */
export function parseCodeHref(href: string): CodeTarget | null {
  if (!isCodeHref(href)) return null;
  const rest = href.slice('code:'.length);
  const hash = rest.indexOf('#');
  const rawPath = hash < 0 ? rest : rest.slice(0, hash);
  let path: string;
  try { path = decodeURIComponent(rawPath); } catch { return null; }
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return null;
  if (path.split('/').includes('..')) return null;
  if (hash < 0) return { path, start: null, end: null };
  const m = FRAGMENT.exec(rest.slice(hash + 1));
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] === undefined ? start : Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || start > end) return null;
  return { path, start, end };
}

/** Replaces `[text](code:…)` links with their plain text; code (fenced, indented, inline) is left alone. */
export function stripCodeLinks(markdown: string): string {
  if (!markdown.includes('code:')) return markdown;
  return mapProse(markdown, (s) => s.replace(CODE_LINK, '$1'));
}
