'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Book, Folder, LessonFile } from '@/lib/types';
import { EnvPanel } from '@/components/EnvPanel';
import { FolderList } from '@/components/FolderList';
import { FilesList } from '@/components/files/FilesList';
import { moveTarget } from '@/lib/client/move';

const NEW = '__new__';
const json = { 'Content-Type': 'application/json' };

/** Books (Journal last) and the book the start picker defaults to (the last one used). */
export function useBooks() {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [lastBookId, setLastBookId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const res = await fetch('/api/books', { cache: 'no-store' });
      if (!res.ok) throw new Error(res.statusText);
      const body = (await res.json()) as { books: Book[]; lastBookId: string };
      setBooks(body.books);
      setLastBookId(body.lastBookId);
      setError(null);
    } catch (err) {
      setBooks((b) => b ?? []);
      setError(String(err));
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { books, setBooks, lastBookId, error, reload };
}

/** Creates a book; returns it, or throws with the server's message. */
export async function createBook(title: string): Promise<Book> {
  const res = await fetch('/api/books', { method: 'POST', headers: json, body: JSON.stringify({ title }) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? res.statusText);
  return body as Book;
}

/**
 * A book select with a "New book…" option: choosing it swaps in an inline input to name the book;
 * creating it adds it to `books` and selects it.
 */
export function BookPicker({ books, value, onChange, onBooksChange, disabled, label = 'Book', inline }: {
  books: Book[];
  value: string;
  /** `created` is set when the pick is a book just made with "New book…". */
  onChange: (bookId: string, created?: Book) => void;
  onBooksChange: (books: Book[]) => void;
  disabled?: boolean;
  label?: string;
  /** Quiet start-page line: a visible "Goes in" label and the book name as inline text. */
  inline?: boolean;
}) {
  const selectId = useId();
  const [naming, setNaming] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    const title = naming?.trim();
    if (!title || saving) return;
    setSaving(true);
    setError(null);
    try {
      const b = await createBook(title);
      // Journal stays last.
      const journal = books.filter((x) => x.isJournal);
      onBooksChange([...books.filter((x) => !x.isJournal), b, ...journal]);
      onChange(b.id, b);
      setNaming(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (naming !== null) {
    return (
      <span className="book-picker is-naming">
        <input
          autoFocus
          value={naming}
          maxLength={120}
          onChange={(e) => setNaming(e.target.value)}
          onKeyDown={(e) => {
            // Inside the start form: Enter creates the book, not the lesson.
            if (e.key === 'Enter') { e.preventDefault(); void create(); }
            if (e.key === 'Escape') { e.preventDefault(); setNaming(null); setError(null); }
          }}
          placeholder="Book title"
          aria-label="New book title"
          disabled={saving}
        />
        <button type="button" className="ghost small" onClick={() => void create()} disabled={saving || !naming.trim()}>Create</button>
        <button type="button" className="icon" onClick={() => { setNaming(null); setError(null); }} aria-label="Cancel new book">×</button>
        {error && <span className="book-error" role="alert">{error}</span>}
      </span>
    );
  }

  return (
    <span className={`book-picker${inline ? ' is-inline' : ''}`}>
      {inline && <label htmlFor={selectId} className="book-goes">Goes in</label>}
      <select
        id={selectId}
        value={value}
        disabled={disabled}
        aria-label={inline ? undefined : label}
        title={inline ? label : undefined}
        onChange={(e) => (e.target.value === NEW ? setNaming('') : onChange(e.target.value))}
      >
        {books.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
        <option value={NEW}>New book…</option>
      </select>
      {inline && <span className="book-caret" aria-hidden>▾</span>}
    </span>
  );
}

/**
 * The lesson header's book menu: the book's name opens a panel to move the lesson to another book (it is
 * filed as that book's last chapter; `book` follows once the move succeeds) and to edit its code folders.
 */
export function BookMenu({ lessonId, book, onMove, folders, foldersBusy, onFoldersChange, files = [], onRemoveFile }: {
  /** When set, the menu has an Environment section. */
  lessonId?: string;
  book: Book | null;
  onMove: (book: Book) => Promise<void>;
  folders: Folder[];
  /** A turn is running: folders can't change now. */
  foldersBusy: boolean;
  onFoldersChange: (folders: Folder[]) => Promise<void>;
  /** Files the reader added to the lesson, listed under the folders when there are any. */
  files?: LessonFile[];
  onRemoveFile?: (name: string) => Promise<void>;
}) {
  const { books, setBooks, reload, error: loadError } = useBooks();
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [envOpen, setEnvOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const close = (refocus = false) => { setOpen(false); setError(null); setEnvOpen(false); if (refocus) trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    // A field that handled Escape itself (the new-book name) prevents it: the panel stays.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) close(true); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const move = async (bookId: string, created?: Book) => {
    const t = moveTarget(bookId, book?.id, books ?? [], created);
    if ('stay' in t) return;
    if ('error' in t) { setError(`Couldn't move: ${t.error}`); return; }
    setError(null);
    setMoving(true);
    try {
      await onMove(t.move);
      close();
    } catch (err) {
      setError(`Couldn't move: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setMoving(false);
    }
  };

  const name = book?.title ?? 'Book';
  const folderTip = folders.length ? `\nFolders: ${folders.map((f) => f.path + (f.writable ? ' (editable)' : '')).join(', ')}` : '';
  return (
    <span className="book-menu" ref={ref}>
      <button type="button" className="book-trigger" ref={trigger} aria-expanded={open} aria-haspopup="dialog"
        aria-label={`Book: ${name}. Move this lesson or edit its code folders`}
        title={`Chapter of ${name}${folderTip}`}
        onClick={() => { if (open) close(); else { setError(null); void reload(); setOpen(true); } }}>
        <span className="book-name">{name}</span>
        {folders.length > 0 && <span className="book-folders" aria-hidden>· {folders.length} {folders.length === 1 ? 'folder' : 'folders'}</span>}
        <span className="book-caret" aria-hidden>▾</span>
      </button>
      {open && (
        <div className="book-pop" role="dialog" aria-label="Book and code folders">
          <section>
            <p className="book-pop-label">Move to book</p>
            {books && books.length > 0 ? (
              <BookPicker books={books} value={book?.id ?? ''} onChange={(id, created) => void move(id, created)} onBooksChange={setBooks}
                disabled={moving} label="Move this lesson to another book" />
            ) : loadError ? (
              <span className="book-error" role="alert">
                Couldn't load books. <button type="button" className="ghost small" onClick={() => void reload()}>Retry</button>
              </span>
            ) : <span className="book-loading">Loading…</span>}
            {moving && <span className="book-loading">Moving…</span>}
            {error && <p className="book-error" role="alert">{error}</p>}
          </section>
          <section>
            <p className="book-pop-label">Code folders</p>
            <p className="plan-note">Code this lesson can go through.</p>
            <FolderList folders={folders} onChange={onFoldersChange} disabled={foldersBusy}
              busyNote="You can change folders when Lerna finishes." />
          </section>
          {files.length > 0 && onRemoveFile && <section><FilesList files={files} onRemove={onRemoveFile} /></section>}
          {lessonId && (
            <section>
              <p className="book-pop-label">Environment</p>
              {envOpen ? <EnvPanel lessonId={lessonId} /> : (
                <button type="button" className="ghost small" aria-expanded={false} onClick={() => setEnvOpen(true)}>Environment</button>
              )}
            </section>
          )}
          <button type="button" className="icon book-pop-close" onClick={() => close(true)} aria-label="Close book menu">×</button>
        </div>
      )}
    </span>
  );
}
