'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBanner } from '@/components/ErrorBanner';
import { PaperGlance } from '@/components/paper/PaperGlance';
import { HighlightBoxes, LernaColumn, NotesPane, PinMarkers, surfacePointer } from '@/components/LernaColumn';
import { OutlineBar } from '@/components/OutlineBar';
import { BookMenu } from '@/components/BookPicker';
import { PinGutter } from '@/components/PinGutter';
import { SelectionPopover } from '@/components/SelectionPopover';
import { supportsHighlights, useAnchors } from '@/components/useAnchors';
import type { LessonState } from '@/components/useLesson';
import { CodeRunsContext, useCodeRuns } from '@/components/useCodeRuns';
import { useNotes } from '@/components/useNotes';
import { CodeLinksContext, type CodeLinks } from '@/components/repo/CodeLinks';
import { CodeView, lineCount } from '@/components/repo/CodeView';
import { FileTree } from '@/components/repo/FileTree';
import { RepoToolbar } from '@/components/repo/RepoToolbar';
import { useRepoFiles } from '@/components/repo/useRepoFiles';
import { topLine, useRepoPosition } from '@/components/repo/useRepoPosition';
import { isMarkdownPath } from '@/lib/repo/markdown';
import { machineName } from '@/lib/client/machine';
import type { CodeTarget } from '@/lib/repo/links';
import { isCodeAnchor, isMessageAnchor, type Anchor, type SideQuestion } from '@/lib/types';

const NO_CELLS: never[] = [];
/** The pin gutter beside the code: its width, the gap before it, and the room after it. */
const GUTTER_W = 260, GUTTER_GAP = 24, GUTTER_PAD = 16;

/** The README to open first: the one in the lesson's focus folder, else the root's. */
function readmeOf(files: string[], subpath: string): string | null {
  for (const dir of subpath ? [subpath, ''] : ['']) {
    const prefix = dir ? `${dir}/` : '';
    const hit = files.find((f) => f.startsWith(prefix) && !f.slice(prefix.length).includes('/') && /^readme(\.|$)/i.test(f.slice(prefix.length)));
    if (hit) return hit;
  }
  return null;
}

/**
 * A repo lesson: the file tree and the open file (with pins on its lines in a gutter beside it), and Lerna's
 * column on the right (replies with `code:` links into the files, pins on replies inline under them, the
 * composer). Below 1200 px Lerna's column is a drawer. A repo cloned on the other machine shows where;
 * Lerna's column still works.
 */
export function RepoLesson({ id, L }: { id: string; L: LessonState }) {
  const data = L.data!;
  const repo = data.repo!;
  const lessonCode = useMemo(() => ({ messages: data.messages, sideQuestions: data.sideQuestions, sideTurns: data.sideTurns }),
    [data.messages, data.sideQuestions, data.sideTurns]);
  const runs = useCodeRuns(id, data.cells ?? NO_CELLS, lessonCode);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [codeDraft, setCodeDraft] = useState<Range | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [filesOpen, setFilesOpen] = useState(true);
  /** Markdown files show formatted unless the reader asks for their source. */
  const [formatted, setFormatted] = useState(true);
  const [paintFallback, setPaintFallback] = useState(false);
  const [mode, setMode] = useState<'lesson' | 'notes'>(() => data.view?.mode ?? 'lesson');
  const notesMode = mode === 'notes';

  useEffect(() => { setPaintFallback(!supportsHighlights()); }, []);
  useEffect(() => {
    if (!focusId) return;
    const t = setTimeout(() => setFocusId(null), 1800);
    return () => clearTimeout(t);
  }, [focusId]);
  useEffect(() => { document.title = `${data.lesson.title} · Lerna`; }, [data.lesson.title]);

  const { files, treeError, retryTree, contents, load } = useRepoFiles(repo.id, repo.available);
  const fileSet = useMemo(() => (files ? new Set(files) : null), [files]);
  const lengths = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [p, f] of Object.entries(contents)) if ('text' in f) out[p] = lineCount(f.text);
    return out;
  }, [contents]);

  /** The open file and the line it opened at; the range a link flashes in it. */
  const [at, setAt] = useState<{ path: string; line: number | null } | null>(null);
  const [flash, setFlash] = useState<{ path: string; start: number; end: number } | null>(null);
  const path = at?.path ?? null;
  const file = path ? contents[path] : undefined;

  const view = data.view;
  const stored = useMemo(() => (view?.repoPath ? { path: view.repoPath, line: view.repoLine ?? 1, mode: view.mode } : null),
    []); // eslint-disable-line react-hooks/exhaustive-deps
  useRepoPosition({ lessonId: id, scrollerRef, path, line: at?.line ?? null, stored, mode });

  const openFile = useCallback((p: string, line: number | null = null) => {
    setFlash(null);
    setAt({ path: p, line });
    void load(p);
  }, [load]);

  // Once the file list is in: reopen where the reader left off, else the README.
  const started = useRef(false);
  useEffect(() => {
    if (!files || started.current) return;
    started.current = true;
    if (stored && files.includes(stored.path)) openFile(stored.path, stored.line);
    else { const readme = readmeOf(files, repo.subpath); if (readme) openFile(readme); }
  }, [files, stored, repo.subpath, openFile]);

  /** A link: open its file (kept where it is if already open) and flash its lines, if the file has them. */
  const openTarget = useCallback((t: CodeTarget) => {
    setDrawer(false); // narrow: show the code
    setFlash(null);
    setAt((cur) => (cur?.path === t.path ? cur : { path: t.path, line: null }));
    void load(t.path).then((f) => {
      if (t.start !== null && t.end !== null && 'text' in f && t.end <= lineCount(f.text)) setFlash({ path: t.path, start: t.start, end: t.end });
    });
  }, [load]);
  // Unknown paths are plain text; so are lines past the end of a file already read.
  const links = useMemo<CodeLinks | null>(() => {
    if (!fileSet) return null;
    return {
      resolve: (t) => (!fileSet.has(t.path) || (t.end !== null && lengths[t.path] !== undefined && t.end > lengths[t.path]) ? null : t),
      open: openTarget,
    };
  }, [fileSet, lengths, openTarget]);

  const sqs = useMemo(() => [...data.sideQuestions].sort((a, b) => a.createdAt - b.createdAt), [data.sideQuestions]);
  const numbers = useMemo(() => Object.fromEntries(sqs.map((q, i) => [q.id, i + 1])), [sqs]);
  const fileQs = useMemo(() => sqs.filter((q) => isCodeAnchor(q.anchor) && q.anchor.repoId === repo.id && q.anchor.path === path && q.state !== 'closed'),
    [sqs, repo.id, path]);
  const coachQs = useMemo(() => sqs.filter((q) => isMessageAnchor(q.anchor) && q.state !== 'closed'), [sqs]);
  const closed = sqs.filter((q) => q.state === 'closed');
  const otherFileQs = sqs.filter((q) => isCodeAnchor(q.anchor) && q.anchor.repoId === repo.id && q.anchor.path !== path && q.state !== 'closed');
  const openFilePins = fileQs.filter((q) => q.state === 'open');
  const gutterOpen = openFilePins.length > 0;
  const collapsedFile = fileQs.filter((q) => q.state === 'collapsed');
  // Anchors live in the open file's lines: in Notes mode there is nothing to paint.
  const anchoredCode = useMemo(() => (notesMode ? [] : fileQs.map((q) => ({ id: q.id, anchor: q.anchor, state: q.state }))), [fileQs, notesMode]);
  const codeKey = `${mode}:${formatted}:${path}:${file ? Object.keys(file)[0] : ''}:${gutterOpen}:${anchoredCode.map((p) => p.id + p.state).join(',')}`;
  const codeGeo = useAnchors(codeRef, anchoredCode, codeKey, hovered, codeDraft, 'cd');

  const messages = data.messages;
  const notesKey = `${messages.length}:${data.lesson.updatedAt}:${data.sideQuestions.length}`;
  const N = useNotes(id, notesMode, !!L.turn || data.busy, notesKey);

  const onCodeDraft = useCallback((r: Range | null) => setCodeDraft(r), []);
  const onAsk = useCallback(async (anchor: Anchor, question: string) => {
    if (isMessageAnchor(anchor)) setDrawer(true);
    const sid = await L.ask(anchor, question);
    if (sid) setFocusId(sid);
  }, [L.ask]); // eslint-disable-line react-hooks/exhaustive-deps

  const setPin = (sid: string, s: SideQuestion['state']) => void L.setPinState(sid, s);
  const reopen = (sid: string) => {
    setPin(sid, 'open');
    setFocusId(sid);
    const q = sqs.find((x) => x.id === sid);
    if (q && isMessageAnchor(q.anchor)) setDrawer(true);
    if (q && isCodeAnchor(q.anchor) && q.anchor.path !== path && fileSet?.has(q.anchor.path)) openFile(q.anchor.path, q.anchor.startLine);
  };

  const lessonBusy = !!L.turn || data.busy;
  const isMd = !!path && isMarkdownPath(path);
  /** Switches a Markdown file between formatted and source, keeping the line at the top of the view. */
  const toggleSource = () => {
    const scroller = scrollerRef.current;
    const shown = scroller?.querySelector<HTMLElement>('[data-code-text], [data-md-text]');
    const line = scroller && shown && path ? topLine(scroller, shown) : null;
    if (path) setAt({ path, line });
    setFlash(null);
    setFormatted((f) => !f);
  };

  return (
    <div className="lesson-page paper-lesson-page">
      <OutlineBar lesson={data.lesson} busy={lessonBusy} onSave={L.saveOutline} mode={mode} onMode={setMode}
        book={<BookMenu lessonId={id} book={data.book} onMove={L.moveToBook} folders={data.folders ?? []} foldersBusy={lessonBusy} onFoldersChange={L.saveFolders}
          files={data.files ?? []} onRemoveFile={L.removeFile} />} />
      <ErrorBanner error={L.error} onDismiss={L.dismissError} />

      {notesMode && <NotesPane N={N} numbers={numbers} header={N.notes?.repo ? <PaperGlance title="Codebase at a glance" {...N.notes.repo} /> : undefined} />}

      {/* Kept laid out (invisible) in Notes mode: the code keeps its place, the composer its draft. */}
      <div className={`paper-lesson repo-lesson${notesMode ? ' is-away' : ''}`} inert={notesMode}>
        <CodeLinksContext.Provider value={links}>
          <CodeRunsContext.Provider value={runs}>
            <div className="paper-main">
              {repo.available
                ? (
                  <>
                    <RepoToolbar path={path} lines={path && lengths[path] !== undefined ? lengths[path] : null}
                      filesOpen={filesOpen} onToggleFiles={() => setFilesOpen((o) => !o)}
                      source={isMd && file && 'text' in file ? !formatted : null} onToggleSource={toggleSource} />
                    <div className="repo-body">
                      {filesOpen && (
                        <div className="repo-files">
                          {files
                            ? <FileTree files={files} subpath={repo.subpath} current={path} onOpen={(p) => openFile(p)} />
                            : treeError !== null
                              ? (
                                <div className="code-note is-error" role="alert">
                                  <p>Couldn’t list the files in this repo.{treeError ? ` ${treeError}` : ''}</p>
                                  <button type="button" className="small" onClick={retryTree}>Try again</button>
                                </div>
                              )
                              : <p className="code-note">Listing the files…</p>}
                        </div>
                      )}
                      <div ref={scrollerRef} className="paper-scroller code-scroller">
                        {/* The pin gutter takes room only while the open file has open pins; otherwise the code gets it. */}
                        <div ref={codeRef} className={`paper-surface code-surface${gutterOpen ? ' has-pins' : ''}`}
                          style={gutterOpen ? { gridTemplateColumns: `minmax(0, 1fr) ${GUTTER_W}px`, columnGap: GUTTER_GAP, paddingRight: GUTTER_PAD } : undefined}
                          {...surfacePointer(codeRef, codeGeo, hovered, setHovered, (sid) => {
                            if (sqs.find((s) => s.id === sid)?.state === 'collapsed') setPin(sid, 'open');
                            setFocusId(sid);
                          })}>
                          {paintFallback && <HighlightBoxes pins={fileQs} geo={codeGeo} hovered={hovered} />}
                          <CodeView repoId={repo.id} path={path} file={file} line={at?.line ?? null} formatted={formatted} scrollerRef={scrollerRef}
                            flash={flash && flash.path === path ? flash : null} />
                          <PinMarkers pins={collapsedFile} geo={codeGeo} numbers={numbers} hovered={hovered} onHover={setHovered}
                            onReopen={(sid) => { setPin(sid, 'open'); setFocusId(sid); }} />
                          {gutterOpen && <PinGutter
                            pins={openFilePins}
                            numbers={numbers}
                            geo={codeGeo}
                            turns={data.sideTurns}
                            folders={data.folders ?? []}
                            streams={L.sideStreams}
                            hoveredId={hovered}
                            focusId={focusId}
                            onHover={setHovered}
                            onState={(sid, s) => setPin(sid, s)}
                            onFollowUp={(sid, t) => void L.followUp(sid, t)}
                          />}
                          {!notesMode && <SelectionPopover surfaceRef={codeRef} onDraft={onCodeDraft} onAsk={onAsk} />}
                        </div>
                      </div>
                    </div>
                  </>
                )
                : (
                  <div className="repo-unavailable">
                    <p>This repo was cloned on {machineName(repo.machine)}. Switch back to read it here.</p>
                  </div>
                )}
            </div>

            <LernaColumn L={L} drawer={drawer} mode={mode} pins={coachQs} closed={closed} elsewhere={otherFileQs} numbers={numbers}
              hovered={hovered} setHovered={setHovered} focusId={focusId} setFocusId={setFocusId} paintFallback={paintFallback}
              onAsk={onAsk} onReopen={reopen} relayout={`${files ? 1 : 0}:${Object.keys(lengths).length}`}
              hint="Select any lines of code, or any passage here, to ask about them." />
          </CodeRunsContext.Provider>
        </CodeLinksContext.Provider>
      </div>

      {!notesMode && (
        <button type="button" className="lerna-toggle" onClick={() => setDrawer((d) => !d)} aria-expanded={drawer}>
          {drawer ? 'Hide Lerna' : 'Lerna'}
        </button>
      )}
    </div>
  );
}
