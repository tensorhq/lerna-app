'use client';

import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { common, createLowlight } from 'lowlight';
import { MarkdownFile } from '@/components/repo/MarkdownFile';
import { blocksFor } from '@/lib/anchor/mdBlocks';
import { isMarkdownPath } from '@/lib/repo/markdown';

/** A file of the repo as the file route gives it, or why it couldn't be read. */
export type RepoFile = { text: string } | { notShown: true } | { error: string };

const lowlight = createLowlight(common);
/** Above this many characters a file is shown plain: highlighting it would stall the page. */
const HIGHLIGHT_MAX = 300_000;
const FLASH_MS = 1800;

/** The file's lines as the view shows them (a final newline ends the last line rather than starting another). */
export function splitLines(text: string): string[] {
  const lines = text.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}
export const lineCount = (text: string) => splitLines(text).length;

/** The highlight.js language for a path: its extension, else its lowercased name (`Makefile`); null when none is registered. */
export function languageOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  for (const c of [dot > 0 ? name.slice(dot + 1) : '', name]) if (c && lowlight.registered(c)) return c;
  return null;
}

type Tok = { text: string; cls: string };
type HastNode = { type: string; value?: string; properties?: { className?: unknown }; children?: HastNode[] };

/** Highlighted tokens per line: a token spanning lines (a block comment) is cut at each line end. */
function tokenLines(text: string, lang: string | null): Tok[][] {
  if (!lang || text.length > HIGHLIGHT_MAX) return splitLines(text).map((l) => (l ? [{ text: l, cls: '' }] : []));
  const out: Tok[][] = [[]];
  const walk = (nodes: HastNode[], cls: string) => {
    for (const n of nodes) {
      if (n.type === 'text') {
        const parts = (n.value ?? '').split('\n');
        parts.forEach((p, i) => {
          if (i > 0) out.push([]);
          if (p) out[out.length - 1].push({ text: p, cls });
        });
      } else if (n.children) {
        const own = Array.isArray(n.properties?.className) ? (n.properties.className as string[]).join(' ') : '';
        walk(n.children, [cls, own].filter(Boolean).join(' '));
      }
    }
  };
  walk(lowlight.highlight(lang, text).children as HastNode[], '');
  if (out.length > 1 && out[out.length - 1].length === 0 && text.endsWith('\n')) out.pop();
  return out;
}

/**
 * The lines of one file. Each line ends in a `\n` text node, so the host's plain text is the file's text
 * and anchors are offsets into it; line numbers are CSS (`data-n`), not text, so find and selections skip them.
 */
const Lines = memo(function Lines({ repoId, path, text, ref }: { repoId: string; path: string; text: string; ref: RefObject<HTMLDivElement | null> }) {
  const lines = useMemo(() => tokenLines(text, languageOf(path)), [text, path]);
  return (
    <div ref={ref} className="code-lines" data-code-text="" data-repo-id={repoId} data-path={path}>
      {lines.map((toks, i) => (
        <div key={i} className="code-line" data-n={i + 1}>
          {toks.map((t, j) => (t.cls ? <span key={j} className={t.cls}>{t.text}</span> : t.text))}
          {'\n'}
        </div>
      ))}
    </div>
  );
});

/** The first and last elements showing lines [start, end]: numbered lines, or a formatted file's blocks. */
function elsFor(view: HTMLElement, start: number, end: number): [HTMLElement, HTMLElement] | null {
  if (view.hasAttribute('data-md-text')) {
    const hit = blocksFor(view, start, end);
    return hit.length ? [hit[0], hit[hit.length - 1]] : null;
  }
  const a = view.children[start - 1] as HTMLElement | undefined, b = view.children[end - 1] as HTMLElement | undefined;
  return a && b ? [a, b] : null;
}

/** Scrolls `scroller` so line `n` of `view` sits `ratio` of the way down. */
function scrollToLine(scroller: HTMLElement, view: HTMLElement, n: number, ratio: number) {
  const el = elsFor(view, n, n)?.[0];
  if (!el) return;
  const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  scroller.scrollTop += top - scroller.clientHeight * ratio;
}

/**
 * The open file: numbered, highlighted lines (language from the extension; plain when unknown), or for a Markdown
 * file with `formatted`, the file formatted as GitHub shows it. A new file (or the other view of it)
 * opens at `line` (or the top); `flash` (a link's range, a new object per click) scrolls there and paints
 * the lines briefly, with its own color, distinct from pins and find.
 */
export function CodeView({ repoId, path, file, flash, line = null, formatted = false, scrollerRef }: {
  repoId: string;
  path: string | null;
  /** undefined while loading. */
  file: RepoFile | undefined;
  flash: { start: number; end: number } | null;
  line?: number | null;
  /** Show a Markdown file formatted rather than as source lines. */
  formatted?: boolean;
  scrollerRef: RefObject<HTMLElement | null>;
}) {
  const linesRef = useRef<HTMLDivElement>(null);
  const text = file && 'text' in file ? file.text : null;
  /** The flashed range and where it sits (lines wrap, so it is measured). */
  const [shown, setShown] = useState<{ start: number; end: number; top: number; height: number } | null>(null);
  const placed = useRef<string | null>(null);
  const md = !!path && formatted && isMarkdownPath(path);
  const viewKey = `${path}:${md}`;

  // Passive effects: they run once the scroller (an ancestor) has its ref, even on the first mount.
  // A file just rendered: open it at its line (or the top), unless a flash places it.
  useEffect(() => {
    const scroller = scrollerRef.current, lines = linesRef.current;
    if (text === null || !path || !scroller || !lines || placed.current === viewKey) return;
    placed.current = viewKey;
    if (flash) return;
    scroller.scrollTop = 0;
    if (line && line > 1) scrollToLine(scroller, lines, line, 0);
  }, [text, path, viewKey, line, flash, scrollerRef]);

  useEffect(() => {
    const scroller = scrollerRef.current, lines = linesRef.current;
    if (!flash || text === null || !lines) { setShown(null); return; }
    const els = elsFor(lines, flash.start, flash.end);
    const box = lines.parentElement;
    if (!els || !box) { setShown(null); return; }
    if (scroller) scrollToLine(scroller, lines, flash.start, 1 / 3);
    const base = box.getBoundingClientRect().top;
    const top = els[0].getBoundingClientRect().top - base;
    setShown({ ...flash, top, height: els[1].getBoundingClientRect().bottom - base - top });
  }, [flash, text, viewKey, scrollerRef]);
  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setShown(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [shown]);

  if (!path) return <div className="code-view"><p className="code-note">Pick a file to read it here.</p></div>;
  if (!file) return <div className="code-view"><p className="code-note">Opening {path}…</p></div>;
  if ('notShown' in file) return <div className="code-view"><p className="code-note">This file isn't shown (binary or larger than 1 MB).</p></div>;
  if ('error' in file) return <div className="code-view"><p className="code-note is-error">{file.error}</p></div>;
  return (
    <div className="code-view">
      {shown && (
        <div className="code-flash" aria-hidden data-start={shown.start} data-end={shown.end}
          style={{ top: shown.top, height: shown.height }} />
      )}
      {md
        ? <MarkdownFile ref={linesRef} repoId={repoId} path={path} text={file.text} />
        : <Lines ref={linesRef} repoId={repoId} path={path} text={file.text} />}
    </div>
  );
}
