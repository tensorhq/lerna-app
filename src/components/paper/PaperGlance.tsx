import { Markdown } from '@/components/Markdown';

/** A paper (or, with `title`, repo) chapter's citation and "Paper at a glance", first in the chapter's notes. */
export function PaperGlance({ citation, url, glance, updating, title = 'Paper at a glance' }: {
  citation: string; url: string; glance: string | null; updating: boolean; title?: string;
}) {
  return (
    <section className="paper-glance" aria-label={title}>
      <h3>{title}</h3>
      <p className="paper-glance-cite">{url ? <a href={url} target="_blank" rel="noreferrer">{citation}</a> : citation}</p>
      {updating && glance !== null && <p className="notes-status">updating<span className="dots" aria-hidden /></p>}
      {glance !== null
        ? <div className="teacher"><Markdown text={glance} /></div>
        : <p className="notes-empty">Written as you read.</p>}
    </section>
  );
}
