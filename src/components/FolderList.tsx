'use client';

import { useState } from 'react';
import type { Folder } from '@/lib/types';

/** The list as sent to the server (which checks every path again). */
const strip = (fs: Folder[]): Folder[] => fs.map(({ path, writable }) => ({ path, writable }));

const base = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;

/**
 * A lesson's code folders: each with "Claude can edit files here" and a remove button, plus a path field
 * to add one. The server checks each path (here or over SSH) when the list is saved; `onChange` may throw
 * with its message, which is shown under the list.
 */
export function FolderList({ folders, onChange, disabled, busyNote }: {
  folders: Folder[];
  onChange: (folders: Folder[]) => Promise<void> | void;
  disabled?: boolean;
  /** Shown when `disabled` because a turn is running. */
  busyNote?: string;
}) {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = disabled || saving;

  const save = async (next: Folder[]): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      await onChange(next);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  };
  const add = async () => {
    const p = draft.trim();
    if (!p || off) return;
    if (folders.some((f) => f.path === p)) { setDraft(''); return; }
    if (await save([...strip(folders), { path: p, writable: false }])) setDraft('');
  };

  return (
    <div className="folders">
      {folders.length > 0 && (
        <ul className="folder-rows">
          {folders.map((f) => (
            <li key={f.path} className="folder-row">
              <span className="folder-path" title={f.path}><span className="folder-base">{base(f.path)}</span> <span className="folder-full">{f.path}</span></span>
              {f.unavailable && (
                <span className="folder-unavailable" title="It was checked on the other machine, or it is gone. Claude doesn’t see it now. Saving the list checks it again where Claude runs.">
                  unavailable where Claude runs now
                </span>
              )}
              {f.locked ? <span className="folder-locked">the repo (read-only)</span> : (
              <label className="folder-edit" title="Claude may create and change files here (never delete them or run commands)">
                <input type="checkbox" checked={f.writable} disabled={off}
                  onChange={(e) => void save(strip(folders).map((g) => (g.path === f.path ? { ...g, writable: e.target.checked } : g)))} />
                Claude can edit files here
              </label>)}
              {!f.locked && <button type="button" className="icon" disabled={off} onClick={() => void save(strip(folders).filter((g) => g.path !== f.path))}
                aria-label={`Remove ${f.path}`} title="Remove this folder">×</button>}
            </li>
          ))}
        </ul>
      )}
      <form className="folder-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="/full/path/to/a/project" disabled={off}
          aria-label="Folder path" spellCheck={false} autoCapitalize="off" autoCorrect="off" />
        <button type="submit" className="ghost small" disabled={off || !draft.trim()}>{saving ? 'Checking…' : 'Add folder'}</button>
      </form>
      {error && <p className="folder-error" role="alert">{error}</p>}
      {disabled && busyNote && <p className="folder-note">{busyNote}</p>}
      <p className="folder-note">
        Lerna and side questions may read these folders, and nothing else on the machine where Claude runs.
        {folders.some((f) => f.writable) && ' Keep editable folders under git, so you can review changes with git diff and undo them.'}
      </p>
    </div>
  );
}

/** "Changed: a, b" under a reply that edited files. Paths inside an attached folder are shown from its name. */
export function ChangedFiles({ files, folders = [] }: { files: string[] | null | undefined; folders?: Folder[] }) {
  if (!files?.length) return null;
  const show = (p: string) => {
    const f = folders.filter((x) => p.startsWith(x.path.replace(/\/+$/, '') + '/')).sort((a, b) => b.path.length - a.path.length)[0];
    return f ? `${base(f.path)}/${p.slice(f.path.replace(/\/+$/, '').length + 1)}` : p;
  };
  return (
    <p className="changed-files">
      Changed:{' '}
      {files.map((p, i) => (
        <span key={p}>{i > 0 && ', '}<code title={p}>{show(p)}</code></span>
      ))}
    </p>
  );
}
