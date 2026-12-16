'use client';

/**
 * The bar above the code: show or hide the file tree, the open file's path, its length, and for a Markdown file
 * a Source button (formatted, the default, or its numbered source lines). Nothing floats over the code.
 */
export function RepoToolbar({ path, lines, filesOpen, onToggleFiles, source = null, onToggleSource }: {
  path: string | null;
  lines: number | null;
  filesOpen: boolean;
  onToggleFiles(): void;
  /** Showing a Markdown file's source (true) or formatted (false); null: not a Markdown file. */
  source?: boolean | null;
  onToggleSource?(): void;
}) {
  return (
    <div className="paper-toolbar repo-toolbar" role="toolbar" aria-label="Code" data-find-skip="">
      <div className="paper-tb-group">
        <button type="button" className={`paper-tb-btn${filesOpen ? ' is-on' : ''}`} aria-pressed={filesOpen} onClick={onToggleFiles}>Files</button>
        <span className="repo-tb-path" title={path ?? undefined}>{path ?? ''}</span>
      </div>
      <div className="paper-tb-group">
        {lines !== null && <span className="repo-tb-lines">{lines === 1 ? '1 line' : `${lines} lines`}</span>}
        {source !== null && (
          <button type="button" className={`paper-tb-btn${source ? ' is-on' : ''}`} aria-pressed={source} onClick={onToggleSource}
            title={source ? 'Show it formatted' : 'Show the numbered source lines'}>Source</button>
        )}
      </div>
    </div>
  );
}
