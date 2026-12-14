/**
 * Mid-stream teacher text still carries raw protocol markers. Hide any ```outline block (complete
 * or still open) and `<step-done …/>` markers (complete, or partially written at the very end).
 */
export function cleanStreamingText(raw: string): string {
  let s = raw.replace(/```outline[\s\S]*?(```|$)/g, '');
  s = s.replace(/<step-done\b[^>]*\/>/g, '');
  // A marker still being written at the end: "<", "<st", '<step-done n="2"', '<step-done n="2"/' …
  s = s.replace(/<(?:s(?:t(?:e(?:p(?:-(?:d(?:o(?:n(?:e(?:\s[^>]*)?)?)?)?)?)?)?)?)?)?$/, '');
  // The start of an outline fence at a line start, outside any open code block: "`", "```out" …
  const tail = /(^|\n)`{1,3}(?:o(?:u(?:t(?:l(?:i(?:n(?:e)?)?)?)?)?)?)?$/.exec(s);
  if (tail) {
    const before = s.slice(0, tail.index + tail[1].length);
    const openFences = (before.match(/^```/gm) ?? []).length;
    if (openFences % 2 === 0) s = before;
  }
  return s;
}

/** A fence line: ``` or ~~~ (3 or more), possibly indented and/or inside blockquotes. */
const FENCE_OPEN = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})[ \t]*$/;

/**
 * Splits markdown into prose and fenced code blocks (``` or ~~~ of 3 or more, closed by a fence of the same
 * character at least as long; an unclosed fence runs to the end). Joining the parts gives back `md` exactly.
 */
export function splitFences(md: string): { code: boolean; text: string }[] {
  const lines = md.split('\n');
  const out: { code: boolean; text: string }[] = [];
  let prose: string[] = [];
  const flush = () => { if (prose.length) out.push({ code: false, text: prose.join('\n') }); prose = []; };
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i]);
    // A backtick fence's info string cannot contain backticks: ```a``` on one line is inline code, not a fence.
    if (!open || (open[1][0] === '`' && open[2].includes('`'))) { prose.push(lines[i]); continue; }
    flush();
    const block = [lines[i]];
    for (i++; i < lines.length; i++) {
      block.push(lines[i]);
      const close = FENCE_CLOSE.exec(lines[i]);
      if (close && close[1][0] === open[1][0] && close[1].length >= open[1].length) break;
    }
    out.push({ code: true, text: block.join('\n') });
  }
  flush();
  // Each part but the last lost the newline that separated it from the next.
  return out.map((p, k) => (k < out.length - 1 ? { ...p, text: `${p.text}\n` } : p));
}

/**
 * remark-math only understands `$…$` / `$$…$$`; Claude often writes `\(…\)` and `\[…\]`.
 * Convert those outside fenced code (``` and ~~~ fences are never altered) and inline code.
 */
export function normalizeMath(md: string): string {
  return splitFences(md)
    .map(({ code, text }) => (code ? text : text
      .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
      .map((part, i) => {
        if (i % 2 === 1) return part; // code
        return part
          .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `\n$$\n${m.trim()}\n$$\n`)
          .replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => `$${m.trim()}$`);
      })
      .join('')))
    .join('');
}

/** Trim whitespace off a [start, end) span of `plain`. Returns null if nothing is left. */
export function trimSpan(plain: string, start: number, end: number): { start: number; end: number } | null {
  while (start < end && /\s/.test(plain[start])) start++;
  while (end > start && /\s/.test(plain[end - 1])) end--;
  return end > start ? { start, end } : null;
}
