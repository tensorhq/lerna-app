'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { EnvInfo, LessonPackage } from '@/lib/run/types';

const REASON: Record<string, string> = {
  import: 'imported by a block',
  error: 'needed when a block ran',
  prelude: 'for torch/np shortcuts',
};

const where = (machine: string) => (machine === 'local' ? 'this computer' : machine.replace(/^ssh:/, ''));

function PackageRow({ p }: { p: LessonPackage }) {
  return (
    <li className="env-pkg" title={p.reason ? REASON[p.reason] : undefined}>
      <span className="env-pkg-name">{p.pkg}</span>
      <span className="env-pkg-version">{p.version ?? ''}</span>
      {p.auto && <span className="env-pkg-auto">added automatically</span>}
    </li>
  );
}

/**
 * The lesson's Python environment: where it lives, its packages, and Reset. Loads when mounted (the panel
 * opening) and polls every 2 s while installs are running.
 */
export function EnvPanel({ lessonId }: { lessonId: string }) {
  const [env, setEnv] = useState<EnvInfo | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(new AbortController());
  const url = `/api/lessons/${encodeURIComponent(lessonId)}/env`;

  // Only the latest load may update the screen; a poll is skipped while another load is in flight.
  const seq = useRef(0);
  const inflight = useRef(false);
  const load = useCallback(async (force = false) => {
    if (inflight.current && !force) return;
    const mine = ++seq.current;
    const signal = alive.current.signal;
    inflight.current = true;
    try {
      const res = await fetch(url, { cache: 'no-store', signal });
      if (!res.ok) throw new Error(res.statusText || String(res.status));
      const body = (await res.json()) as { env: EnvInfo | null };
      if (mine !== seq.current) return;
      setEnv(body.env);
      setError(null);
    } catch (err) {
      if (signal.aborted || mine !== seq.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setEnv((e) => e ?? null);
    } finally {
      if (mine === seq.current) inflight.current = false;
    }
  }, [url]);

  useEffect(() => {
    alive.current = new AbortController();
    inflight.current = false; // a new run always fetches, whatever the previous run left in flight
    setEnv(undefined);
    setError(null);
    void load();
    return () => { alive.current.abort(); seq.current++; inflight.current = false; };
  }, [load]);

  const preparing = env?.preparing.length ? env.preparing : null;
  useEffect(() => {
    if (!preparing) return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [preparing, load]);

  const reset = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(url, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: alive.current.signal,
      });
      if (res.status === 409) setNote('Wait for the run to finish');
      else if (!res.ok) {
        const b = await res.json().catch(() => null);
        setNote(`Couldn't reset: ${b?.error ?? (res.statusText || res.status)}`);
      }
      else { setEnv(null); await load(true); }
    } catch (err) {
      if (!alive.current.signal.aborted) setNote(`Couldn't reset: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  if (env === undefined) return <span className="book-loading">Loading…</span>;
  return (
    <div className="env-panel">
      {error && <p className="book-error" role="alert">Couldn't load the environment: {error}</p>}
      {env === null ? (
        !error && <p className="plan-note">No environment yet. It is created the first time you press Run.</p>
      ) : (
        <>
          <p className="env-where">
            <span className="folder-full">{env.dir}</span> on {where(env.machine)}
          </p>
          {env.kind === 'project' && <p className="env-quiet">Your project at {env.cwd} is installed in editable mode</p>}
          {env.kind === 'folder' && <p className="env-quiet">In your folder {env.dir}</p>}
          {env.packages.length > 0 ? (
            <ul className="env-pkgs">{env.packages.map((p) => <PackageRow key={p.pkg} p={p} />)}</ul>
          ) : <p className="plan-note">No packages yet.</p>}
          {preparing && <p className="env-quiet">Preparing {preparing.join(', ')}…</p>}
          <div className="env-reset">
            {confirming ? (
              <span>
                Delete the environment?{' '}
                <button type="button" className="ghost small" onClick={() => void reset()} disabled={busy}>Yes</button>
                {' · '}
                <button type="button" className="ghost small" onClick={() => setConfirming(false)} disabled={busy}>No</button>
              </span>
            ) : (
              <button type="button" className="ghost small" onClick={() => { setNote(null); setConfirming(true); }}>Reset environment</button>
            )}
          </div>
          {note && <p className="book-error" role="alert">{note}</p>}
        </>
      )}
    </div>
  );
}
