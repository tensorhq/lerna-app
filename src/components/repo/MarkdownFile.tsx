'use client';

import { memo, useCallback, useContext, useMemo, type ComponentProps, type Ref } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import rehypeHighlight from 'rehype-highlight';
import type { PluggableList } from 'unified';
import { CodeLinksContext } from '@/components/repo/CodeLinks';
import { setSource } from '@/lib/anchor/mdBlocks';
import { isOutsideHref, markdownSchema, rehypeSourceLines, repoImageType, resolveRepoPath } from '@/lib/repo/markdown';

const remarkPlugins: PluggableList = [remarkGfm];
// Raw HTML parsed, then tagged with source lines, then sanitized (scripts, handlers, unsafe URLs go), then highlighted.
const rehypePlugins: PluggableList = [rehypeRaw, rehypeSourceLines, [rehypeSanitize, markdownSchema], [rehypeHighlight, { detect: false, ignoreMissing: true }]];

/**
 * A Markdown file shown formatted, the way GitHub shows it: HTML in it rendered (sanitized), relative links
 * opening the repo's files in the code view, relative images read from the clone. Its block elements carry
 * their source lines, so selections and pins here are code anchors on the file's lines.
 */
export const MarkdownFile = memo(function MarkdownFile({ repoId, path, text, ref }: {
  repoId: string;
  path: string;
  text: string;
  ref: Ref<HTMLDivElement>;
}) {
  const links = useContext(CodeLinksContext);
  const components = useMemo<Components>(() => {
    function A({ node, href, children, ...rest }: ComponentProps<'a'> & ExtraProps) {
      if (typeof href !== 'string' || !href) return <span>{children}</span>;
      if (isOutsideHref(href)) return href.startsWith('#') ? <span>{children}</span> : <a href={href} {...rest}>{children}</a>;
      const t = resolveRepoPath(path, href);
      const hit = t && links ? links.resolve(t) : null;
      if (!hit || !links) return <span>{children}</span>;
      return <a className="code-ref" href="#" onClick={(e) => { e.preventDefault(); links.open(hit); }}>{children}</a>;
    }
    function Img({ node, src, alt, ...rest }: ComponentProps<'img'> & ExtraProps) {
      if (typeof src !== 'string' || !src) return null;
      if (/^https?:\/\//i.test(src)) return <img src={src} alt={alt ?? ''} loading="lazy" referrerPolicy="no-referrer" {...rest} />;
      const t = resolveRepoPath(path, src);
      if (!t || !repoImageType(t.path)) return alt ? <span className="md-alt">{alt}</span> : null;
      const url = `/api/repos/${encodeURIComponent(repoId)}/raw?path=${encodeURIComponent(t.path)}`;
      return <img src={url} alt={alt ?? ''} loading="lazy" {...rest} />;
    }
    return { a: A, img: Img };
  }, [links, path, repoId]);
  // The file's text goes with the element, so a selection here anchors to the source lines.
  const attach = useCallback((el: HTMLDivElement | null) => {
    if (el) setSource(el, text);
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as { current: HTMLDivElement | null }).current = el;
  }, [ref, text]);
  return (
    <div ref={attach} className="md-file" data-md-text="" data-repo-id={repoId} data-path={path}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={defaultUrlTransform}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
