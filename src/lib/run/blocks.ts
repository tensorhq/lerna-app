import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Root, Code } from 'mdast';
import { normalizeMath } from '@/lib/client/text';

// Client-safe: no node imports. The server-only hash lives in ./hash.ts.
export const PYTHON_LANGS = new Set(['python', 'py', 'python3']);

function collect(node: { type: string; children?: unknown[] }, out: Code[]): void {
  if (node.type === 'code') {
    const c = node as Code;
    if (c.lang && PYTHON_LANGS.has(c.lang.toLowerCase())) out.push(c);
    return;
  }
  for (const ch of node.children ?? []) collect(ch as { type: string; children?: unknown[] }, out);
}

export function pythonBlocks(markdown: string): { index: number; code: string }[] {
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(markdown) as Root;
  const nodes: Code[] = [];
  collect(tree, nodes);
  return nodes.map((n, index) => ({ index, code: n.value }));
}

/**
 * A message's Python blocks as the page shows them: Markdown renders (and remarkRunIndex counts) the
 * normalizeMath'd text, so server and client both read blocks from that same source. Use this, not pythonBlocks,
 * for any message content, so block indices and code agree everywhere (hashes, refs, the teacher's code_runs).
 */
export function messageBlocks(content: string): { index: number; code: string }[] {
  return pythonBlocks(normalizeMath(content));
}

/** Remark plugin: tags each Python code block with data-run-index, matching pythonBlocks. */
export function remarkRunIndex() {
  return (tree: Root) => {
    const nodes: Code[] = [];
    collect(tree, nodes);
    nodes.forEach((n, i) => {
      const data = (n.data ??= {}) as { hProperties?: Record<string, unknown> };
      data.hProperties = { ...data.hProperties, 'data-run-index': String(i) };
    });
  };
}
