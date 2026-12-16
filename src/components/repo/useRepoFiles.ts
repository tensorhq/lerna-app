'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RepoFile } from '@/components/repo/CodeView';

/**
 * The repo's file list (or why it couldn't be read, with a retry) and the files read so far (each fetched once per session; a failed read is not
 * kept, so opening it again retries). Nothing is fetched while `enabled` is false (a repo cloned on the
 * other machine).
 */
export function useRepoFiles(repoId: string, enabled: boolean) {
  const base = `/api/repos/${encodeURIComponent(repoId)}`;
  const [files, setFiles] = useState<string[] | null>(null);
  const [contents, setContents] = useState<Record<string, RepoFile>>({});
  const inflight = useRef(new Map<string, Promise<RepoFile>>());
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  /** Why the file list couldn't be read (null: fine or still loading); `attempt` re-runs the fetch. */
  const [treeError, setTreeError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let dead = false;
    setTreeError(null);
    fetch(`${base}/tree`, { cache: 'no-store' })
      .then(async (r) => {
        const b = await r.json().catch(() => null) as { files?: unknown; error?: unknown } | null;
        if (dead) return;
        if (r.ok && Array.isArray(b?.files)) setFiles(b.files as string[]);
        else setTreeError(typeof b?.error === 'string' ? b.error : '');
      })
      .catch(() => { if (!dead) setTreeError(''); });
    return () => { dead = true; };
  }, [base, enabled, attempt]);
  const retryTree = useCallback(() => setAttempt((n) => n + 1), []);

  const contentsRef = useRef(contents); contentsRef.current = contents;
  /** Reads a file (or returns the copy already read). */
  const load = useCallback((path: string): Promise<RepoFile> => {
    const have = contentsRef.current[path];
    if (have && !('error' in have)) return Promise.resolve(have);
    const pending = inflight.current.get(path);
    if (pending) return pending;
    const p = fetch(`${base}/file?path=${encodeURIComponent(path)}`, { cache: 'no-store' })
      .then(async (r) => {
        const b = await r.json().catch(() => null) as { text?: unknown; notShown?: unknown; error?: unknown } | null;
        if (r.ok && typeof b?.text === 'string') return { text: b.text };
        if (r.ok && b?.notShown === true) return { notShown: true as const };
        return { error: typeof b?.error === 'string' ? b.error : 'Couldn’t open this file.' };
      })
      .catch(() => ({ error: 'Couldn’t open this file.' }))
      .then((f: RepoFile) => {
        inflight.current.delete(path);
        if (alive.current) setContents((c) => ({ ...c, [path]: f }));
        return f;
      });
    inflight.current.set(path, p);
    return p;
  }, [base]);

  return { files, treeError, retryTree, contents, load };
}
