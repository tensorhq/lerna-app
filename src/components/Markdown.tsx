'use client';

import { memo, useContext, useMemo, type ComponentProps } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown';
import type { PluggableList } from 'unified';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { normalizeMath } from '@/lib/client/text';
import { remarkRunIndex } from '@/lib/run/blocks';
import { messageBlocks } from '@/lib/run/blocks';
import { RunnableCode, type RunTarget } from '@/components/RunnableCode';
import { PaperLinksContext } from '@/components/paper/PaperLinks';
import { isPaperHref } from '@/lib/paper/links';
import { CodeLinksContext } from '@/components/repo/CodeLinks';
import { isCodeHref, parseCodeHref } from '@/lib/repo/links';

const baseRemarkPlugins: PluggableList = [remarkGfm, remarkMath];
const rehypePlugins = [[rehypeKatex, { throwOnError: false, strict: 'ignore' }], [rehypeHighlight, { detect: false, ignoreMissing: true }]] as any;

type HastNode = { type: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

/** The data-run-index of a <pre>'s <code>, if remarkRunIndex tagged it. */
function runIndex(pre: HastNode | undefined): number | null {
  const code = pre?.children?.find((c) => c.type === 'element' && c.tagName === 'code');
  const v = code?.properties?.dataRunIndex ?? code?.properties?.['data-run-index'];
  return v == null ? null : Number(v);
}

/** Keeps `paper:` and `code:` hrefs (links into the paper / the repo's code); everything else gets react-markdown's default (safe) transform. */
function urlTransform(url: string): string {
  return isPaperHref(url) || isCodeHref(url) ? url : defaultUrlTransform(url);
}

/**
 * A link. `code:<path>#L<a>-L<b>` links resolve through CodeLinksContext the same way (unsafe, unknown or no context → plain text).
 * `paper:<target>` links resolve through PaperLinksContext: found → a link that opens the
 * paper there; not found, or no context → plain text. Any other link renders as react-markdown's default.
 */
function Link({ node, href, children, ...rest }: ComponentProps<'a'> & ExtraProps) {
  const links = useContext(PaperLinksContext);
  const codeLinks = useContext(CodeLinksContext);
  if (typeof href === 'string' && isCodeHref(href)) {
    const target = parseCodeHref(href);
    const hit = target && codeLinks ? codeLinks.resolve(target) : null;
    if (!codeLinks || !hit) return <span>{children}</span>;
    return (
      <a className="code-ref" href="#" onClick={(e) => { e.preventDefault(); codeLinks.open(hit); }}>{children}</a>
    );
  }
  if (typeof href !== 'string' || !isPaperHref(href)) return <a href={href} {...rest}>{children}</a>;
  const hit = links?.resolve(href.slice('paper:'.length)) ?? null;
  if (!links || !hit) return <span>{children}</span>;
  return (
    <a className="paper-ref" href="#" onClick={(e) => { e.preventDefault(); links.open(hit); }}>{children}</a>
  );
}

const linkOnly: Components = { a: Link };

/**
 * GitHub-flavored Markdown (tables, strikethrough, task lists) with KaTeX math and highlighted code. Memoized: same text → same DOM (anchors rely on it).
 * `remarkPlugins` run after the built-in ones; pass a stable array (a new one re-renders).
 * With `run` (a stable object), Python blocks become runnable; their state comes from CodeRunsContext, so run updates never re-render this.
 * `paper:` links read PaperLinksContext inside the link component, so a resolver change never re-renders the rest.
 */
export const Markdown = memo(function Markdown({ text, remarkPlugins, run }: { text: string; remarkPlugins?: PluggableList; run?: RunTarget }) {
  const plugins = useMemo(() => {
    const extra = [...(remarkPlugins ?? []), ...(run ? [remarkRunIndex] : [])];
    return extra.length ? [...baseRemarkPlugins, ...extra] : baseRemarkPlugins;
  }, [remarkPlugins, run]);
  const source = normalizeMath(text);
  const blocks = useMemo(() => (run ? messageBlocks(text) : []), [run, text]);
  const components = useMemo<Components>(() => (run ? {
    a: Link,
    pre({ node, children }) {
      const i = runIndex(node as HastNode | undefined);
      if (i === null) return <pre>{children}</pre>;
      return <RunnableCode run={run} index={i} original={blocks[i]?.code ?? ''}>{children}</RunnableCode>;
    },
  } : linkOnly), [run, blocks]);
  return (
    <ReactMarkdown remarkPlugins={plugins} rehypePlugins={rehypePlugins} components={components} urlTransform={urlTransform}>
      {source}
    </ReactMarkdown>
  );
});
