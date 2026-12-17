import path from 'node:path';

export const LIMITS = { fileBytes: 20 * 1024 * 1024, lessonBytes: 200 * 1024 * 1024 };

const START = String.raw`(?:file:\/\/|~\/|\/)`;
// Quoted: opening quote not glued to a word (so apostrophes in prose don't open one).
const QUOTED = String.raw`(?<![\w])(["'])(${START}[^\n]*?)\1`;
// Bare: not glued to a word, URL scheme, or earlier path; runs to whitespace or a bracket/quote,
// keeping backslash-escaped spaces.
const BARE = String.raw`(?<![\w:./~-])(${START}(?:\\ |[^\s\`"'<>()\[\]{}])+)`;
const TOKEN = new RegExp(`${QUOTED}|${BARE}`, 'g');

function isPathLike(p: string): boolean {
  if (p.startsWith('file://')) return p.length > 'file://'.length;
  if (p.startsWith('~/')) return p.length > 2;
  return /^\/[^/]+\/[^/]/.test(p);
}

/** Paths as written in text, deduped, in order. Quoted tokens keep their quotes. */
export function findPaths(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(TOKEN)) {
    let raw: string;
    let inner: string;
    if (m[1]) {
      inner = m[2];
      raw = m[0];
    } else {
      inner = raw = m[3].replace(/[.,;:!?]+$/, '');
    }
    if (!isPathLike(inner) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

/** Turn a path as written (quotes, file:// URL, escaped spaces, ~) into an absolute path. */
export function normalizePath(raw: string, home: string): string {
  let p = raw.trim();
  const q = p.match(/^(["'])(.*)\1$/s);
  if (q) p = q[2];
  if (p.startsWith('file://')) {
    let rest = p.slice('file://'.length);
    try {
      rest = decodeURIComponent(rest);
    } catch {
      /* keep as written */
    }
    p = rest.startsWith('/') ? rest : rest.replace(/^[^/]*/, ''); // drop a host such as localhost
  } else {
    p = p.replace(/\\ /g, ' ');
  }
  if (p === '~') p = home;
  else if (p.startsWith('~/')) p = path.join(home, p.slice(2));
  return path.resolve(p);
}
