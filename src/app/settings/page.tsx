'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { escapeLeaves } from '@/lib/client/escape';
import { HealthChecks } from '@/components/HealthChecks';
import type { Health } from '@/lib/health';
import type { UvCheck } from '@/lib/run/machine';
import { LernaMark } from '@/components/LernaMark';

type Transport = 'local' | 'ssh';

/** Where Claude runs: this computer, or an SSH host (a server of yours). Not health-gated: it's how a broken SSH setup gets fixed. */
export default function Settings() {
  const [transport, setTransport] = useState<Transport>('local');
  const [host, setHost] = useState('');
  const [saved, setSaved] = useState<{ transport: Transport; host: string } | null>(null);
  const [result, setResult] = useState<{ health: Health; uv: UvCheck | null; tested: boolean } | null>(null);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();

  // The desktop window has no back button: Escape goes back to the lessons, unless it is meant for typing
  // (an IME composition, or a text field with something in it or unsaved).
  const dirty = !saved || saved.transport !== transport || (transport === 'ssh' && saved.host !== host.trim());
  const escapeState = useRef({ dirty });
  escapeState.current = { dirty };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (!escapeLeaves(document.activeElement, escapeState.current.dirty)) return;
      router.push('/');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router]);

  useEffect(() => {
    fetch('/api/settings', { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error ?? r.statusText);
        setTransport(j.transport);
        setHost(j.host);
        setSaved(j);
      })
      .catch((e) => setErr(`Couldn't load settings: ${String(e instanceof Error ? e.message : e)}`));
  }, []);

  const send = async (method: 'POST' | 'PUT') => {
    setBusy(method === 'POST' ? 'test' : 'save');
    setErr(null);
    setResult(null);
    try {
      const r = await fetch('/api/settings', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ transport, host }) });
      const j = await r.json();
      if (!r.ok) { setErr(j.error ?? r.statusText); return; }
      if (j.settings) setSaved(j.settings);
      setResult({ health: j.health, uv: j.uv ?? null, tested: method === 'POST' });
    } catch (e) {
      setErr(`Couldn't reach the Lerna server: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const canSend = !busy && (transport === 'local' || host.trim() !== '');

  return (
    <main className="home setup settings">
      <nav className="page-back"><Link href="/">← Lessons</Link></nav>
      <header className="home-head">
        <p className="brand"><Link href="/" className="brand-link"><LernaMark />Lerna</Link></p>
        <h1>Settings</h1>
      </header>
      {err && <p className="setup-error" role="alert">{err}</p>}

      <form className="setup-check" onSubmit={(e) => { e.preventDefault(); void send('PUT'); }}>
        <fieldset className="choice">
          <legend>Claude runs on</legend>
          <label><input type="radio" name="transport" checked={transport === 'local'} onChange={() => setTransport('local')} /> This computer</label>
          <label><input type="radio" name="transport" checked={transport === 'ssh'} onChange={() => setTransport('ssh')} /> An SSH host</label>
        </fieldset>

        {transport === 'ssh' && (
          <div className="setup-path">
            <label htmlFor="ssh-host" className="muted">
              Host, as in <code>~/.ssh/config</code> or <code>user@host</code> / <code>user@host:port</code>. Lerna uses your SSH key or agent and never asks for a password.
            </label>
            <div><input id="ssh-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="homeserver" autoComplete="off" spellCheck={false} disabled={!!busy} /></div>
            <p className="muted">Your lessons, notes and books stay on this computer. Only the Claude calls go to the server, which uses its own Claude Code login.</p>
          </div>
        )}

        <div className="actions">
          <button type="button" className="ghost" onClick={() => void send('POST')} disabled={!canSend}>{busy === 'test' ? 'Testing…' : 'Test connection'}</button>
          <button type="submit" disabled={!canSend || !dirty}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        </div>
      </form>

      {result && (
        <section className="setup-check">
          <p className="muted">{result.tested ? 'Test (not saved):' : 'Saved'}</p>
          <HealthChecks h={result.health} />
          {result.uv && (
            <p className={result.uv.ok ? 'muted' : 'fix'}>{result.uv.ok ? `uv ${result.uv.version ?? ''}` : result.uv.fix}</p>
          )}
          {result.health.fix && <p className="fix">{result.health.fix}</p>}
          {!result.tested && <p><Link href="/">Back to lessons</Link></p>}
        </section>
      )}
    </main>
  );
}
