'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ErrorBanner } from '@/components/ErrorBanner';
import { Markdown } from '@/components/Markdown';
import { PaperGlance } from '@/components/paper/PaperGlance';
import { NotesView } from '@/components/NotesView';
import { useBook, type Chapter } from '@/components/useBook';
import type { StreamError } from '@/lib/client/sse';

/** A chapter's key ideas and review questions, or a quiet line saying why they aren't there. */
function EndMatter({ c }: { c: Chapter }) {
  const hasNotes = c.sections.some((s) => s.body !== null);
  const missing = c.extrasUpdating
    ? <>Being written<span className="dots" aria-hidden /></>
    : hasNotes ? 'Not written yet.' : 'These appear once the chapter has notes.';
  const part = (title: string, text: string | undefined) => (
    <div className="endmatter-part">
      <h3>{title}</h3>
      {text ? <div className="teacher"><Markdown text={text} /></div> : <p className="notes-empty">{missing}</p>}
    </div>
  );
  return (
    <section className="endmatter" aria-label="End of chapter">
      {c.extras && c.extrasUpdating && <p className="notes-status">updating<span className="dots" aria-hidden /></p>}
      {part('Key ideas', c.extras?.keyIdeas)}
      {part('Review questions', c.extras?.review)}
    </section>
  );
}

type ExportState =
  | { kind: 'idle' }
  | { kind: 'running'; anyway: boolean; endMatter?: boolean }
  | { kind: 'done'; missing: string[] }
  | { kind: 'failed'; text: string; canRetry: boolean; hasTex: boolean; missing: string[] };

type ExportReply = {
  ok: boolean; pdf?: string; line?: string; missing?: boolean; busy?: boolean; error?: string; missingEndMatter?: string[];
  where?: { chapter: number; chapterTitle: string; sectionTitle: string } | null;
};

/** Exports the book to PDF with Tectonic and shows how it went, with the next useful actions. */
function useExport(bid: string) {
  const [state, setState] = useState<ExportState>({ kind: 'idle' });
  const [openError, setOpenError] = useState<string | null>(null);

  const open = async (what: 'pdf' | 'folder' | 'tex') => {
    setOpenError(null);
    try {
      const res = await fetch(`/api/books/${bid}/open`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ what }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? res.statusText);
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : String(err));
    }
  };

  const run = async (anyway: boolean) => {
    setState({ kind: 'running', anyway });
    setOpenError(null);
    // While the export runs, ask what it is doing: it first waits for chapter end matter being written.
    let polling = true;
    const poll = async () => {
      while (polling) {
        try {
          const p = (await (await fetch(`/api/books/${bid}/export`)).json()) as { phase: string | null };
          if (polling) setState((s) => (s.kind === 'running' ? { ...s, endMatter: p.phase === 'end-matter' } : s));
        } catch { /* the POST reports errors */ }
        await new Promise((r) => setTimeout(r, 1000));
      }
    };
    void poll();
    try {
      const res = await fetch(`/api/books/${bid}/export`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ anyway }),
      });
      const r = (await res.json().catch(() => null)) as ExportReply | null;
      const missing = r?.missingEndMatter ?? [];
      if (r?.ok) {
        setState({ kind: 'done', missing });
        void open('pdf');
        return;
      }
      const line = r?.line ?? r?.error ?? res.statusText;
      const text = r?.where ? `Chapter ${r.where.chapter} (${r.where.chapterTitle}), section “${r.where.sectionTitle}”: ${line}` : line;
      const tex = !r?.missing && !r?.busy && res.ok;
      setState({ kind: 'failed', text, canRetry: tex && !!r?.where && !anyway, hasTex: tex, missing });
    } catch (err) {
      setState({ kind: 'failed', text: `The export didn’t finish: ${err instanceof Error ? err.message : String(err)}`, canRetry: false, hasTex: false, missing: [] });
    } finally {
      polling = false;
    }
  };

  return { state, run, open, openError };
}

function ExportStatus({ x }: { x: ReturnType<typeof useExport> }) {
  const { state } = x;
  if (state.kind === 'idle') return null;
  return (
    <div className="export-status" role="status" aria-live="polite">
      <div className="export-status-inner">
        {state.kind === 'running' && state.endMatter && (
          <p className="muted">Writing chapter end matter<span className="dots" aria-hidden /></p>
        )}
        {state.kind === 'running' && !state.endMatter && (
          <p className="muted">
            {state.anyway ? 'Exporting, setting the failing math as text' : 'Exporting with Tectonic'}<span className="dots" aria-hidden />
            <span className="export-hint"> The first export downloads LaTeX packages and can take a few minutes.</span>
          </p>
        )}
        {state.kind === 'done' && (
          <>
            <p>The PDF is ready.</p>
            <button type="button" className="ghost small" onClick={() => void x.open('pdf')}>Open PDF</button>
            <button type="button" className="ghost small" onClick={() => void x.open('folder')}>Show in Finder</button>
          </>
        )}
        {state.kind === 'failed' && (
          <>
            <p className="export-error">{state.text}</p>
            {state.canRetry && <button type="button" className="ghost small" onClick={() => void x.run(true)}>Export anyway</button>}
            {state.hasTex && <button type="button" className="ghost small" onClick={() => void x.open('tex')}>Show .tex in Finder</button>}
          </>
        )}
        {(state.kind === 'done' || state.kind === 'failed') && state.missing.length > 0 && (
          <p className="muted">Key ideas and review questions not up to date for: {state.missing.join(', ')}</p>
        )}
        {x.openError && <p className="export-error">{x.openError}</p>}
      </div>
    </div>
  );
}

export default function BookPage() {
  const { bid } = useParams<{ bid: string }>();
  const B = useBook(bid);
  const [error, setError] = useState<StreamError | null>(null);
  const [moving, setMoving] = useState(false);
  const exp = useExport(bid);
  const chapters = B.data?.chapters ?? [];

  useEffect(() => { if (B.data) document.title = `${B.data.book.title} · Lerna`; }, [B.data?.book.title]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = async (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (moving || j < 0 || j >= chapters.length) return;
    const ids = chapters.map((c) => c.lessonId);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setMoving(true);
    setError(null);
    B.reorder(ids);
    try {
      const res = await fetch(`/api/books/${bid}/order`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lessonIds: ids }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? res.statusText);
    } catch (err) {
      setError({ error: 'failed', message: `Couldn't reorder the chapters: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setMoving(false);
      void B.refresh();
    }
  };

  if (B.notFound) return <main className="empty"><p>That book doesn’t exist.</p><Link href="/">All lessons</Link></main>;
  if (!B.data) {
    return (
      <main className="empty">
        {B.failed
          ? <div className="turn-failed" role="alert"><p>The book couldn’t load.</p><button type="button" className="small" onClick={() => void B.refresh()}>Retry</button></div>
          : <p className="muted">Opening the book…</p>}
      </main>
    );
  }

  return (
    <div className="book-page">
      <header className="book-bar">
        <div className="book-bar-inner">
          <Link href="/" className="brand">Lerna</Link>
          <h1 className="book-title">{B.data.book.title}</h1>
          <span className="spacer" />
          <button type="button" className="ghost small" onClick={() => void exp.run(false)}
            disabled={exp.state.kind === 'running' || chapters.length === 0}>
            {exp.state.kind === 'running' ? <>Exporting<span className="dots" aria-hidden /></> : 'Export PDF'}
          </button>
        </div>
        <ExportStatus x={exp} />
      </header>
      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      {chapters.length === 0 && <main className="empty"><p className="muted">This book has no chapters yet.</p></main>}
      {chapters.map((c, i) => (
        <div key={c.lessonId} className="surface notes-surface chapter">
          <NotesView
            sections={c.sections}
            numbers={c.numbers}
            questions={c.questions}
            linkFor={(stepId) => `/lessons/${c.lessonId}?step=${encodeURIComponent(stepId)}`}
            header={(
              <>
              <header className="chapter-head">
                <p className="chapter-num">Chapter {i + 1}</p>
                <h2 className="chapter-title"><Link href={`/lessons/${c.lessonId}`}>{c.title}</Link></h2>
                <span className="chapter-move">
                  <button type="button" className="icon" onClick={() => void move(i, -1)} disabled={moving || i === 0}
                    aria-label={`Move “${c.title}” up`} title="Move up">↑</button>
                  <button type="button" className="icon" onClick={() => void move(i, 1)} disabled={moving || i === chapters.length - 1}
                    aria-label={`Move “${c.title}” down`} title="Move down">↓</button>
                </span>
              </header>
              {c.paper && <PaperGlance citation={c.paper.citation} url={c.paper.url} glance={c.paper.glance} updating={c.extrasUpdating} />}
              {c.repo && <PaperGlance title="Codebase at a glance" citation={c.repo.citation} url={c.repo.url} glance={c.repo.glance} updating={c.extrasUpdating} />}
              </>
            )}
            footer={<EndMatter c={c} />}
          />
        </div>
      ))}
    </div>
  );
}
