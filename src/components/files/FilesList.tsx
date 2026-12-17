'use client';

import { useState } from 'react';
import type { LessonFile } from '@/lib/types';

/** "512 bytes", "820 KB", "2.4 MB". */
export function formatSize(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** The lesson's files in the folder menu: name · size · Remove (the lesson's copy only). */
export function FilesList({ files, onRemove }: { files: LessonFile[]; onRemove: (name: string) => Promise<void> }) {
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (name: string) => {
    setRemoving(name);
    setError(null);
    try {
      await onRemove(name);
    } catch (err) {
      setError(`Couldn't remove ${name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div className="files-list">
      <p className="book-pop-label">Files you added</p>
      <ul className="file-rows">
        {files.map((f) => (
          <li key={f.name} className="file-row">
            <span className="file-name" title={f.sourcePath ?? f.name}>{f.name}</span>
            <span className="file-size">{formatSize(f.size)}</span>
            <button type="button" className="ghost small" disabled={removing !== null} onClick={() => void remove(f.name)}>Remove</button>
          </li>
        ))}
      </ul>
      {error && <p className="book-error" role="alert">{error}</p>}
    </div>
  );
}
