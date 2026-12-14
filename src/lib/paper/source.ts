import { gunzipSync } from 'node:zlib';
import { readTar } from './tar';

export type Unpacked = { kind: 'tex'; files: Record<string, string> } | { kind: 'pdf' } | { kind: 'none' };

const isTar = (b: Buffer) => b.length >= 512 && b.subarray(257, 262).toString('latin1') === 'ustar';
const norm = (n: string) => n.replace(/^(\.\/)+/, '').replace(/\/{2,}/g, '/');

export function unpackEprint(buf: Buffer): Unpacked {
  let raw = buf;
  try {
    raw = gunzipSync(buf);
  } catch {
    // not gzipped; look at the bytes as they are
  }
  if (isTar(raw)) {
    const files: Record<string, string> = {};
    for (const e of readTar(raw)) {
      if (/\.(tex|bbl)$/i.test(e.name)) files[norm(e.name)] = e.data.toString('utf8');
    }
    return Object.keys(files).length ? { kind: 'tex', files } : { kind: 'none' };
  }
  if (raw.subarray(0, 5).toString('latin1') === '%PDF-') return { kind: 'pdf' };
  const text = raw.toString('utf8');
  if (!text.includes('\u0000') && text.includes('\\documentclass')) {
    return { kind: 'tex', files: { 'main.tex': text } };
  }
  return { kind: 'none' };
}

const MAX_DEPTH = 10;

function stripComments(s: string): string {
  return s.replace(/((?:^|[^\\])(?:\\\\)*)%[^\n]*/gm, '$1');
}

export function flattenLatex(files: Record<string, string>): string | null {
  const tex = new Map<string, string>();
  const bbls: [string, string][] = [];
  for (const [name, content] of Object.entries(files)) {
    const n = norm(name);
    if (/\.bbl$/i.test(n)) bbls.push([n, content]);
    else tex.set(n, stripComments(content));
  }
  const candidates = [...tex.entries()].filter(([, c]) => c.includes('\\documentclass'));
  if (!candidates.length) return null;
  const [rootName, rootText] =
    candidates.find(([, c]) => c.includes('\\begin{document}')) ?? candidates[0];

  const find = (ref: string): string | null => {
    const r = norm(ref.trim());
    for (const k of [r, `${r}.tex`]) if (tex.has(k)) return k;
    return null;
  };

  const expand = (text: string, depth: number, stack: Set<string>): string =>
    text.replace(/\\(?:input|include)\s*\{([^}]*)\}/g, (_m, ref: string) => {
      if (depth >= MAX_DEPTH) return '';
      const key = find(ref);
      if (!key || stack.has(key)) return '';
      const next = new Set(stack).add(key);
      return expand(tex.get(key)!, depth + 1, next);
    });

  let out = expand(rootText, 0, new Set([rootName]));
  if (bbls.length) {
    const base = rootName.replace(/\.tex$/i, '') + '.bbl';
    const bbl = (bbls.find(([n]) => n === base) ?? bbls[0])[1];
    out = out.replace(/\\bibliography\s*\{[^}]*\}/g, () => bbl);
  }
  return out;
}

const BIB_KEEP = 30;

export function capPaper(text: string, max = 150_000): { text: string; notes: string[] } {
  const notes: string[] = [];
  if (text.length <= max) return { text, notes };

  const apm = /\\appendix(?![A-Za-z])/.exec(text);
  const ap = apm ? apm.index : -1;
  if (ap !== -1) {
    const after = text.slice(ap + '\\appendix'.length);
    const ends = [after.search(/\\begin\{thebibliography\}|\\bibliography\s*\{|\\bibitem\b/), after.indexOf('\\end{document}')]
      .filter((i) => i !== -1);
    const end = ends.length ? ap + '\\appendix'.length + Math.min(...ends) : text.length;
    text = text.slice(0, ap) + text.slice(end);
    notes.push('Appendix omitted to fit.');
  }

  if (text.length > max) {
    const starts = [...text.matchAll(/\\bibitem\b/g)].map((m) => m.index!);
    if (starts.length > BIB_KEEP) {
      const cut = starts[BIB_KEEP];
      const tail = text.slice(cut);
      const endIdx = tail.search(/\\end\{thebibliography\}|\\end\{document\}/);
      text = text.slice(0, cut) + (endIdx === -1 ? '' : tail.slice(endIdx));
      notes.push(`Bibliography shortened to ${BIB_KEEP} entries.`);
    }
  }

  if (text.length > max) {
    text = text.slice(0, max);
    notes.push(`Truncated after ${max} characters.`);
  }
  return { text, notes };
}
