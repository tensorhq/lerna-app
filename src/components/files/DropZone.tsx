'use client';

import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { errorText } from '@/components/files/AccessBar';
import type { LessonState } from '@/components/useLesson';
import { LIMITS, mb } from '@/lib/files/limits';

const FOLDER_NOTE = "Folders can't be dropped: attach one from the folder menu.";

const hasFiles = (e: { dataTransfer: DataTransfer | null }) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

/** A file's bytes as base64 (the data URL without its prefix). */
export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => { const url = String(r.result); resolve(url.slice(url.indexOf(',') + 1)); };
    r.onerror = () => reject(r.error ?? new Error('unreadable'));
    r.readAsDataURL(file);
  });
}

/** The dropped files, folders set apart (read now: the drop's data is gone once the handler returns). */
function dropped(dt: DataTransfer): { files: File[]; folders: number } {
  const items = Array.from(dt.items ?? []).filter((i) => i.kind === 'file');
  const files: File[] = [];
  let folders = 0;
  Array.from(dt.files).forEach((f, i) => {
    const entry = items[i]?.webkitGetAsEntry?.();
    const isFolder = entry ? entry.isDirectory : f.type === '' && f.size === 0;
    if (isFolder) folders++;
    else files.push(f);
  });
  return { files, folders };
}

/**
 * Dropping files on Lerna's column adds them to the lesson. `zone` goes on the column, `dragging` draws its
 * outline, and `status` (the "Add to this lesson" label, a chip per file being added, refusals) goes above
 * the composer, where it stays in view.
 */
export function useFileDrop(addFiles: LessonState['addFiles']) {
  const [dragging, setDragging] = useState(false);
  const [adding, setAdding] = useState<{ key: number; name: string }[]>([]);
  const [problems, setProblems] = useState<{ key: number; text: string }[]>([]);
  const keys = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // A file dropped beside the column must not open in the window in place of the lesson.
  useEffect(() => {
    const stop = (e: globalThis.DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => { window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop); };
  }, []);

  const problem = (text: string) => setProblems((p) => [...p, { key: ++keys.current, text }]);

  const add = async (files: File[]) => {
    const chips = files.map((f) => ({ key: ++keys.current, name: f.name }));
    setAdding((a) => [...a, ...chips]);
    // One file per request: each chip clears as its file lands, and no request carries more than one file.
    for (const [i, f] of files.entries()) {
      try {
        const errors = await addFiles({ uploads: [{ name: f.name, data: await readBase64(f) }] });
        if (alive.current) errors.forEach((e) => problem(errorText(e)));
      } catch (err) {
        if (alive.current) problem(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (alive.current) setAdding((a) => a.filter((c) => c.key !== chips[i].key));
    }
  };

  const zone = {
    onDragEnter: (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setDragging(true); } },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      const { files, folders } = dropped(e.dataTransfer);
      if (folders) problem(FOLDER_NOTE);
      // Refused before reading, in the server's words: a file over the limit is never read or sent.
      const tooBig = files.filter((f) => f.size > LIMITS.fileBytes);
      tooBig.forEach((f) => problem(`Too large (over ${mb(LIMITS.fileBytes)}): ${f.name}`));
      const ok = files.filter((f) => f.size <= LIMITS.fileBytes);
      if (ok.length) void add(ok);
    },
  };

  let status: ReactNode = null;
  if (dragging || adding.length || problems.length) {
    status = (
      <div className="drop-status">
        {dragging && <p className="drop-label">Add to this lesson</p>}
        {adding.map((c) => <span key={c.key} className="file-chip">Adding {c.name}…</span>)}
        {problems.length > 0 && (
          <ul className="drop-problems" role="alert">
            {problems.map((p) => (
              <li key={p.key}>
                <span>{p.text}</span>
                <button type="button" className="icon" aria-label="Dismiss" onClick={() => setProblems((all) => all.filter((x) => x.key !== p.key))}>×</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return { zone, dragging, status };
}
