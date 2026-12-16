'use client';

import { useEffect, useMemo, useState } from 'react';

type Dir = { dirs: Map<string, Dir>; files: string[] };

function build(files: string[]): Dir {
  const root: Dir = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.split('/');
    let d = root;
    for (const p of parts.slice(0, -1)) {
      let next = d.dirs.get(p);
      if (!next) { next = { dirs: new Map(), files: [] }; d.dirs.set(p, next); }
      d = next;
    }
    d.files.push(parts[parts.length - 1]);
  }
  return root;
}

/** `a/b/c` → `a`, `a/b`, `a/b/c` (each folder from the root down to `path`). */
function chain(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}
const parentOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')));
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/**
 * The repo's files as folders that collapse and expand. Opens expanded down to `subpath` (the lesson's
 * focus; the root's own entries are always listed), and follows the open file: its folders expand.
 */
export function FileTree({ files, subpath, current, onOpen }: {
  files: string[];
  subpath: string;
  current: string | null;
  onOpen(path: string): void;
}) {
  const root = useMemo(() => build(files), [files]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(chain(subpath)));

  useEffect(() => {
    if (!current) return;
    const need = chain(parentOf(current));
    setOpen((s) => (need.every((d) => s.has(d)) ? s : new Set([...s, ...need])));
  }, [current]);

  const toggle = (dir: string) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(dir)) n.delete(dir); else n.add(dir);
    return n;
  });

  const render = (d: Dir, prefix: string, depth: number) => (
    <ul role={depth ? 'group' : 'tree'} aria-label={depth ? undefined : 'Files'}>
      {[...d.dirs.keys()].sort(byName).map((name) => {
        const full = prefix ? `${prefix}/${name}` : name;
        const expanded = open.has(full);
        return (
          <li key={`d:${name}`} role="treeitem" aria-expanded={expanded}>
            <button type="button" className="ft-dir" style={{ paddingLeft: 8 + depth * 14 }} onClick={() => toggle(full)}>
              {name}
            </button>
            {expanded && render(d.dirs.get(name)!, full, depth + 1)}
          </li>
        );
      })}
      {[...d.files].sort(byName).map((name) => {
        const full = prefix ? `${prefix}/${name}` : name;
        const isCurrent = full === current;
        return (
          <li key={`f:${name}`} role="treeitem">
            <button type="button" className={`ft-file${isCurrent ? ' is-current' : ''}`} style={{ paddingLeft: 22 + depth * 14 }}
              aria-current={isCurrent ? 'true' : undefined} title={full} onClick={() => onOpen(full)}>
              {name}
            </button>
          </li>
        );
      })}
    </ul>
  );

  // Navigation, not reading: find (⌘F) searches the open file and Lerna's column, not file names.
  return <nav className="file-tree" data-find-skip="">{render(root, '', 0)}</nav>;
}
