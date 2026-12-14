'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { HealthChecks } from '@/components/HealthChecks';
import type { Health } from '@/lib/health';
import { LernaMark } from '@/components/LernaMark';

/** Shown when Claude Code is missing or logged out (here or on the SSH host), or another Lerna is running. Retry re-runs the checks. */
export default function Setup() {
  const [h, setH] = useState<Health | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [path, setPath] = useState('');

  const load = useCallback(async (fresh: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(`/api/health${fresh ? '?fresh=1' : ''}`, { cache: 'no-store' });
      setH(await r.json());
    } catch (e) {
      setErr(`Couldn't reach the Lerna server: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void load(false); }, [load]);

  const savePath = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/setup/claude-path', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
      const j = await r.json();
      if (!r.ok) setErr(j.error ?? r.statusText);
      else setH(j);
    } finally {
      setBusy(false);
    }
  };

  const retry = <button type="button" onClick={() => void load(true)} disabled={busy}>{busy ? 'Checking…' : 'Retry'}</button>;

  return (
    <main className="home setup">
      <nav className="page-back"><Link href="/">← Lessons</Link></nav>
      <header className="home-head">
        <p className="brand"><Link href="/" className="brand-link"><LernaMark />Lerna</Link></p>
        <h1>{!h ? 'Checking Claude Code…' : h.lockError ? 'Lerna can’t save your lessons' : h.locked ? 'Lerna is already running' : h.ok ? 'Ready' : 'Set up Claude Code'}</h1>
      </header>
      {err && <p className="setup-error" role="alert">{err}</p>}

      {h?.locked && (
        <section className="setup-check">
          <p>Another Lerna{h.holder?.port ? <> (at <a href={`http://127.0.0.1:${h.holder.port}/`}>127.0.0.1:{h.holder.port}</a>)</> : ''} is using your lessons. Only one can run at a time. Close it, then Retry.</p>
          {h.lockFile && (
            <p className="muted">
              If no other Lerna is running, the lock was left behind: delete <code>{h.lockFile}</code>, then Retry.
            </p>
          )}
          {retry}
        </section>
      )}

      {h?.lockError && (
        <section className="setup-check">
          <p className="fix">{h.lockError}</p>
          <p className="muted">Check that the folder exists, that you own it and that the disk isn’t full, then Retry.</p>
          {retry}
        </section>
      )}

      {h && !h.locked && !h.lockError && (
        <section className="setup-check">
          <HealthChecks h={h} />
          {h.fix && <p className="fix">{h.fix}</p>}
          {h.ok ? <p><Link href="/">Open Lerna →</Link></p> : retry}
          <p className="muted">
            Claude runs on {h.transport === 'ssh' ? <>the SSH host <code>{h.host}</code></> : 'this computer'}. <Link href="/settings">Change in Settings</Link>
          </p>

          {!h.ok && h.transport !== 'ssh' && (
            <form className="setup-path" onSubmit={savePath}>
              <label htmlFor="claude-path" className="muted">Installed somewhere else? Path to <code>claude</code> (leave empty to search again):</label>
              <div>
                <input id="claude-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/.local/bin/claude" disabled={busy} />
                <button type="submit" className="ghost" disabled={busy}>Use this path</button>
              </div>
            </form>
          )}
        </section>
      )}
    </main>
  );
}
