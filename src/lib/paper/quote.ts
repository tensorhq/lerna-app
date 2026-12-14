// Pure (no node:* imports): shared by the server and the client.

export type PaperHit = { page: number; start: number; end: number };

/** The page-text rule for pages.json: each item's str, with a newline after items that end a line. */
export function joinTextItems(items: { str: string; hasEOL?: boolean }[]): string {
  let out = '';
  for (const it of items) out += it.hasEOL ? `${it.str}\n` : it.str;
  return out;
}

const DROP = /[\s\-‐­]/u;
const QUOTE_EDGE = /^[\s"'“”‘’]+|[\s"'“”‘’]+$/g;

/** Normalized text plus, for each normalized char, the original span it came from. */
function normalize(s: string): { text: string; starts: number[]; ends: number[] } {
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  for (const ch of s) {
    const len = ch.length;
    const norm = ch.normalize('NFKC').toLowerCase();
    for (const c of norm) {
      if (DROP.test(c)) continue;
      for (let k = 0; k < c.length; k++) { text += c[k]; starts.push(i); ends.push(i + len); }
    }
    i += len;
  }
  return { text, starts, ends };
}

export function findQuote(pages: string[], quote: string): PaperHit | null {
  const needle = normalize(quote.replace(QUOTE_EDGE, '')).text;
  if (needle.length < 4) return null;
  for (let p = 0; p < pages.length; p++) {
    const hay = normalize(pages[p]);
    const at = hay.text.indexOf(needle);
    if (at >= 0) return { page: p + 1, start: hay.starts[at], end: hay.ends[at + needle.length - 1] };
  }
  return null;
}

export function resolveTarget(pages: string[], target: string): PaperHit | { page: number } | null {
  if (target.startsWith('q/')) {
    let phrase: string;
    try { phrase = decodeURIComponent(target.slice(2)); } catch { return null; }
    return findQuote(pages, phrase);
  }
  const cap = /^(figure|fig|table)-(\d+)$/.exec(target);
  if (cap) {
    const label = cap[1] === 'table' ? 'Table' : 'Fig(?:ure|\\.)?';
    const n = cap[2];
    const tail = `\\s*${n}(?!\\d)\\s*[:.|]`;
    const atLine = new RegExp(`^[ \\t]*(?:${label})${tail}`, 'im');
    const anywhere = new RegExp(`(?:${label})${tail}`, 'i');
    for (const re of [atLine, anywhere]) {
      for (let p = 0; p < pages.length; p++) {
        const m = re.exec(pages[p]);
        if (!m) continue;
        const lead = m[0].length - m[0].trimStart().length;
        return { page: p + 1, start: m.index + lead, end: m.index + m[0].length };
      }
    }
    return null;
  }
  const pg = /^p(\d+)$/.exec(target);
  if (pg) {
    const page = Number(pg[1]);
    return page >= 1 && page <= pages.length ? { page } : null;
  }
  return null;
}

const HEADING = /^\d+(?:\.\d+)*\.?[ \t]+[A-Z][^\n]{1,80}$/;

/** The nearest numbered heading line ("3.1 Encoder and Decoder Stacks") before `offset` on `page` (1-based). */
export function sectionAt(pages: string[], page: number, offset: number): string | null {
  for (let p = Math.min(page, pages.length); p >= 1; p--) {
    const text = p === page ? pages[p - 1].slice(0, offset) : pages[p - 1];
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (HEADING.test(line) && !/[.,;]$/.test(line)) return line;
    }
  }
  return null;
}
