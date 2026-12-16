'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RepoFile } from '@/components/repo/CodeView';

/**
 * The repo's file list and the files read so far (each fetched once per session; a failed read is not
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

  useEffect(() => {
    if (!enabled) return;
    let dead = false;
    fetch(`${base}/tree`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { files?: unknown } | null) => { if (!dead && Array.isArray(b?.files)) setFiles(b.files as string[]); })
      .catch(() => {});
    return () => { dead = true; };
  }, [base, enabled]);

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

  return { files, contents, load };
}
