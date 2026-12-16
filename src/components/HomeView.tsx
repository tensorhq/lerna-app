'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { BookPicker, useBooks } from '@/components/BookPicker';
import { FolderList } from '@/components/FolderList';
import { ErrorBanner } from '@/components/ErrorBanner';
import { postSSE, type StreamError } from '@/lib/client/sse';
import { placeholderOnTab } from '@/lib/client/placeholder';
import { parseArxivRef } from '@/lib/paper/arxiv';
import { parseGithubRef } from '@/lib/repo/github';
import type { Folder, Lesson } from '@/lib/types';
import { LernaMark } from '@/components/LernaMark';

const TOPIC_HINT = 'Teach me attention in transformers';
const PAPER_HINT = 'https://arxiv.org/abs/1706.03762';
const REPO_HINT = 'https://github.com/owner/repo';

type Mode = 'topic' | 'paper' | 'repo';

const when = (t: number) =>
  new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

/** `?notice=missing-lesson`: a lerna:// link (desktop app) pointed at a lesson that no longer exists. */
const NOTICES: Record<string, string> = { 'missing-lesson': 'That lesson no longer exists. It may have been deleted.' };

export function HomeView() {
  const router = useRouter();

  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    const n = new URLSearchParams(window.location.search).get('notice');
    if (!n) return;
    setNotice(NOTICES[n] ?? null);
    window.history.replaceState(null, '', '/'); // a reload doesn't show it again
  }, []);
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [topic, setTopic] = useState('');
  const [starting, setStarting] = useState(false);
  /** Paper / repo mode: the field holds an arXiv link or ID / a GitHub repo instead of a topic. */
  const [mode, setMode] = useState<Mode>('topic');
  const [fetching, setFetching] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [paperError, setPaperError] = useState<string | null>(null);
  const [error, setError] = useState<StreamError | null>(null);
  /** Optional code folders for the new lesson; the server checks them when the lesson starts. */
  const [showFolders, setShowFolders] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderError, setFolderError] = useState<string | null>(null);
  const { books, setBooks, lastBookId, error: booksError } = useBooks();
  useEffect(() => { if (booksError) setError({ error: 'failed', message: `Couldn't load books: ${booksError}` }); }, [booksError]);
  /** The picked book; until the owner picks one, the last book used. */
  const [picked, setPicked] = useState<string | null>(null);
  const bookId = picked ?? lastBookId ?? '';
  const hint = mode === 'paper' ? PAPER_HINT : mode === 'repo' ? REPO_HINT : TOPIC_HINT;

  useEffect(() => {
    fetch('/api/lessons', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
      .then(setLessons)
      .catch((err) => { setLessons([]); setError({ error: 'failed', message: String(err) }); });
  }, []);

  /** Lessons under their books, chapters in order; books with no lessons are left out. Journal comes last. */
  const groups = useMemo(() => {
    const all = lessons ?? [];
    const known = new Set((books ?? []).map((b) => b.id));
    const gs = (books ?? []).map((book) => ({
      key: book.id, title: book.title,
      lessons: all.filter((l) => l.bookId === book.id).sort((a, b) => a.positionInBook - b.positionInBook),
    }));
    // Books failed to load (or a lesson's book is unknown): still list those lessons.
    gs.push({ key: '', title: 'Lessons', lessons: all.filter((l) => !known.has(l.bookId)) });
    return gs.filter((g) => g.lessons.length > 0);
  }, [books, lessons]);

  /** Start the lesson, wait only for its id (first `meta` event), then go there; it keeps running server-side. */
  const startLesson = async (subject: { topic: string } | { paperId: string } | { repoId: string; subpath: string; ref: string | null }) => {
    setStarting(true);
    setError(null);
    setFolderError(null);
    const ctl = new AbortController();
    let went = false;
    await postSSE('/api/lessons', { ...subject, ...(bookId ? { bookId } : {}), ...(folders.length ? { folders } : {}) }, {
      onMeta: (m) => {
        if (!m.lessonId) return;
        went = true;
        router.push(`/lessons/${m.lessonId}`);
        ctl.abort();
      },
      onError: (err) => {
        // A folder the server refused (missing, a file, too broad): say so under the folders.
        let body: { error?: string; field?: string } | null = null;
        try { body = err.status === 400 ? JSON.parse(err.message) : null; } catch { /* not JSON */ }
        if (body?.field === 'folders' && body.error) { setShowFolders(true); setFolderError(body.error); } else setError(err);
      },
    }, ctl.signal);
    if (!went) setStarting(false);
  };

  /** Resolve an arXiv reference to a stored paper (the server fetches it), then start its lesson. */
  const startPaper = async (ref: string) => {
    setFetching(true);
    setStarting(true);
    setError(null);
    setPaperError(null);
    let paperId: string | null = null;
    try {
      const res = await fetch('/api/papers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref }) });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.id) paperId = body.id as string;
      else setError({ error: 'failed', message: body?.error || res.statusText || 'Could not fetch the paper.', status: res.status });
    } catch (err) {
      setError({ error: 'failed', message: String(err) });
    }
    setFetching(false);
    if (!paperId) { setStarting(false); return; }
    await startLesson({ paperId });
  };

  /** Clone the repo (the server does it, which can take a while) and store it, then start its lesson. */
  const startRepo = async (ref: string, bare: boolean) => {
    setCloning(true);
    setStarting(true);
    setError(null);
    setPaperError(null);
    let repoId: string | null = null;
    let focus: { subpath: string; ref: string | null } = { subpath: '', ref: null };
    try {
      const res = await fetch('/api/repos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bare ? { ref, bare: true } : { ref }) });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.id) {
        repoId = body.id as string;
        focus = { subpath: typeof body.subpath === 'string' ? body.subpath : '', ref: typeof body.ref === 'string' ? body.ref : null };
      } else setPaperError(body?.error || res.statusText || 'Could not read the repo.');
    } catch (err) {
      setPaperError(String(err));
    }
    setCloning(false);
    if (!repoId) { setStarting(false); return; }
    await startLesson({ repoId, ...focus });
  };

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = topic.trim();
    if (!t || starting) return;
    // A pasted arXiv link or ID is a paper even in topic mode (a topic is never a bare arXiv id).
    if (mode === 'paper' || (mode === 'topic' && parseArxivRef(t))) {
      if (!parseArxivRef(t)) { setPaperError('That doesn’t look like an arXiv link or ID.'); return; }
      await startPaper(t);
      return;
    }
    // A pasted GitHub link is a repo in topic mode; a bare owner/repo only in repo mode.
    if (mode === 'repo' || parseGithubRef(t)) {
      if (!parseGithubRef(t, { bare: mode === 'repo' })) { setPaperError('That doesn’t look like a GitHub repo link.'); return; }
      await startRepo(t, mode === 'repo');
      return;
    }
    await startLesson({ topic: t });
  };

  return (
    <main className="home">
      <header className="home-head">
        <p className="brand"><LernaMark />Lerna <Link href="/settings" className="head-link">Settings</Link></p>
        <h1>What do you want to learn?</h1>
        <p className="muted">Lerna lays out a plan and walks you through it. Select any passage to ask about it in the margin — the lesson stays on track.</p>
      </header>
      {notice && (
        <div className="banner notice" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">×</button>
        </div>
      )}
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      <form className="start" onSubmit={start}>
        <input
          autoFocus
          value={topic}
          maxLength={500}
          onChange={(e) => { setTopic(e.target.value); setPaperError(null); }}
          onKeyDown={(e) => {
            const filled = placeholderOnTab(e, topic, hint);
            if (filled !== null) { e.preventDefault(); setTopic(filled); }
          }}
          placeholder={hint}
          disabled={starting}
          aria-label={mode === 'paper' ? 'arXiv paper' : mode === 'repo' ? 'GitHub repo' : 'Lesson topic'}
        />
        <button type="submit" disabled={starting || !topic.trim()}>
          {fetching ? 'Fetching the paper…' : cloning ? 'Cloning the repo…' : starting ? 'Starting…' : mode === 'paper' ? 'Read paper' : mode === 'repo' ? 'Read repo' : 'Start lesson'}
        </button>
      </form>
      {paperError && <p className="folder-error" role="alert">{paperError}</p>}
      <div className="start-meta">
        {mode !== 'paper' && <button type="button" className="ghost small" disabled={starting} onClick={() => { setMode('paper'); setPaperError(null); }}>Read a paper</button>}
        {mode !== 'repo' && <button type="button" className="ghost small" disabled={starting} onClick={() => { setMode('repo'); setPaperError(null); }}>Read a repo</button>}
        {mode !== 'topic' && <button type="button" className="ghost small" disabled={starting} onClick={() => { setMode('topic'); setPaperError(null); }}>Learn a topic instead</button>}
        {books && books.length > 0 && (
          <BookPicker inline books={books} value={bookId} onChange={(id) => setPicked(id)} onBooksChange={setBooks} disabled={starting} label="Book for this lesson" />
        )}
        {!(showFolders || folders.length) && (
          <button type="button" className="ghost small" onClick={() => setShowFolders(true)}>+ Code folders</button>
        )}
      </div>
      <div className="start-folders">
        {showFolders || folders.length ? (
          <>
            <p className="start-folders-label">Code folders <span className="muted">(optional)</span></p>
            <FolderList folders={folders} disabled={starting} onChange={(f) => { setFolderError(null); setFolders(f); }} />
            {folderError && <p className="folder-error" role="alert">{folderError}</p>}
          </>
        ) : null}
      </div>

      <section className="lessons">
        {lessons === null || books === null ? <p className="muted">Loading…</p> : groups.map(({ key, title, lessons: ls }) => (
          <div key={key} className="book-group">
            <h2>{key ? <Link href={`/books/${key}`} className="book-link">{title}</Link> : title}</h2>
            <ul>
              {ls.map((l) => {
                const done = l.outline.filter((s) => s.done).length;
                return (
                  <li key={l.id}>
                    <Link href={`/lessons/${l.id}`}>
                      <span className="lesson-name">{l.title}</span>
                      <span className="lesson-meta">
                        {l.outline.length ? `${done}/${l.outline.length} steps` : 'no plan yet'} · {when(l.updatedAt)}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>
    </main>
  );
}
