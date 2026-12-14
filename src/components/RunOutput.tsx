'use client';

import type { CellStatus, Install, RunOutput as Out } from '@/lib/run/types';

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Consecutive stdout/stderr chunks read as one stream. */
function merge(outputs: Out[]): Out[] {
  const out: Out[] = [];
  for (const o of outputs) {
    const prev = out[out.length - 1];
    if ((o.type === 'stdout' || o.type === 'stderr') && prev?.type === o.type) out[out.length - 1] = { type: o.type, text: prev.text + o.text };
    else out.push(o);
  }
  return out;
}

/** "· set up numpy, torch for you", with each package's version and time on hover. */
export function InstallNotice({ installs }: { installs: Install[] }) {
  const shown = installs.filter((i) => i.reason === 'import' || i.reason === 'error' || i.reason === 'prelude');
  if (!shown.length) return null;
  const pkgs = [...new Set(shown.map((i) => i.pkg))];
  const title = shown.map((i) => `${i.pkg} ${i.version ?? ''}, ${time(i.at)}`.replace(' ,', ',')).join('\n');
  return <p className="run-installed" title={title}>· set up {pkgs.join(', ')} for you</p>;
}

const ENDED: Partial<Record<CellStatus, string>> = { interrupted: 'Stopped.', timeout: 'Stopped: the run took too long.' };

/** A block's output: streams, values, tracebacks and images, in order. */
export function RunOutputView({ outputs, status }: { outputs: Out[]; status?: CellStatus | null }) {
  const ended = status ? ENDED[status] : undefined;
  if (!outputs.length && !ended) return null;
  return (
    <>
      {merge(outputs).map((o, i) => {
        switch (o.type) {
          case 'stdout': return <pre key={i} className="run-stream">{o.text}</pre>;
          case 'stderr': return <pre key={i} className="run-stream run-stderr">{o.text}</pre>;
          case 'value': return <pre key={i} className="run-stream run-value">{o.text}</pre>;
          case 'error': return <pre key={i} className="run-stream run-error">{o.traceback || `${o.ename}: ${o.evalue}`}</pre>;
          case 'image': return <img key={i} className="run-image" src={`data:image/png;base64,${o.png}`} alt="Output figure" />;
          case 'truncated': return <p key={i} className="run-note">output truncated</p>;
        }
      })}
      {ended && <p className="run-note">{ended}</p>}
    </>
  );
}
