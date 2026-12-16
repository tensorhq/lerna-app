'use client';

/** The bar above the code: show or hide the file tree, the open file's path, and its length. Nothing floats over the code. */
export function RepoToolbar({ path, lines, filesOpen, onToggleFiles }: {
  path: string | null;
  lines: number | null;
  filesOpen: boolean;
  onToggleFiles(): void;
}) {
  return (
    <div className="paper-toolbar repo-toolbar" role="toolbar" aria-label="Code" data-find-skip="">
      <div className="paper-tb-group">
        <button type="button" className={`paper-tb-btn${filesOpen ? ' is-on' : ''}`} aria-pressed={filesOpen} onClick={onToggleFiles}>Files</button>
        <span className="repo-tb-path" title={path ?? undefined}>{path ?? ''}</span>
      </div>
      {lines !== null && <span className="repo-tb-lines">{lines === 1 ? '1 line' : `${lines} lines`}</span>}
    </div>
  );
}
