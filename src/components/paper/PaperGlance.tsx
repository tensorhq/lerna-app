import { Markdown } from '@/components/Markdown';

/** A paper chapter's citation and "Paper at a glance", first in the chapter's notes. */
export function PaperGlance({ citation, url, glance, updating }: {
  citation: string; url: string; glance: string | null; updating: boolean;
}) {
  return (
    <section className="paper-glance" aria-label="Paper at a glance">
      <h3>Paper at a glance</h3>
      <p className="paper-glance-cite"><a href={url} target="_blank" rel="noreferrer">{citation}</a></p>
      {updating && glance !== null && <p className="notes-status">updating<span className="dots" aria-hidden /></p>}
      {glance !== null
        ? <div className="teacher"><Markdown text={glance} /></div>
        : <p className="notes-empty">Written as you read.</p>}
    </section>
  );
}
