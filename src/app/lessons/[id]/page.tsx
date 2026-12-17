'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Composer, composerAbove } from '@/components/Composer';
import { ErrorBanner } from '@/components/ErrorBanner';
import { HealthChecking } from '@/components/HealthChecking';
import { useHealthGate } from '@/components/useHealthGate';
import { HiddenPins } from '@/components/HiddenPins';
import { NotesView } from '@/components/NotesView';
import { OutlineBar } from '@/components/OutlineBar';
import { BookMenu } from '@/components/BookPicker';
import { ChangedFiles } from '@/components/FolderList';
import { PinGutter } from '@/components/PinGutter';
import { SelectionPopover } from '@/components/SelectionPopover';
import { TeacherMessage } from '@/components/TeacherMessage';
import { hitTest, supportsHighlights, useAnchors } from '@/components/useAnchors';
import { useLesson, type LessonState } from '@/components/useLesson';
import { PaperLesson } from '@/components/paper/PaperLesson';
import { RepoLesson } from '@/components/repo/RepoLesson';
import { CodeRunsContext, useCodeRuns } from '@/components/useCodeRuns';
import { useNotes } from '@/components/useNotes';
import { useAccessAsk } from '@/components/files/AccessBar';
import { useFileDrop } from '@/components/files/DropZone';
import { useReadingPosition } from '@/components/useReadingPosition';
import { cleanStreamingText } from '@/lib/client/text';
import type { Anchor } from '@/lib/types';

const NO_CELLS: never[] = [];

export default function LessonPage() {
  const { id } = useParams<{ id: string }>();
  return useHealthGate() ? <LessonView key={id} /> : <HealthChecking />;
}

function LessonView() {
  const { id } = useParams<{ id: string }>();
  const L = useLesson(id);
  // Paper and repo lessons have their own layouts; a topic lesson (and any lesson still loading) the reading surface.
  if (L.data?.repo) return <RepoLesson id={id} L={L} />;
  return L.data?.paper ? <PaperLesson id={id} L={L} /> : <TopicLesson id={id} L={L} />;
}

function TopicLesson({ id, L }: { id: string; L: LessonState }) {
  const { data, turn, sideStreams } = L;
  const lessonCode = useMemo(() => data && { messages: data.messages, sideQuestions: data.sideQuestions, sideTurns: data.sideTurns },
    [data?.messages, data?.sideQuestions, data?.sideTurns]); // eslint-disable-line react-hooks/exhaustive-deps
  const runs = useCodeRuns(id, data?.cells ?? NO_CELLS, lessonCode);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Range | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [paintFallback, setPaintFallback] = useState(false);
  const [mode, setMode] = useState<'lesson' | 'notes'>('lesson');
  const notesMode = mode === 'notes';

  useEffect(() => { setPaintFallback(!supportsHighlights()); }, []);
  useEffect(() => {
    if (!focusId) return;
    const t = setTimeout(() => setFocusId(null), 1800);
    return () => clearTimeout(t);
  }, [focusId]);
  // Reopens where the student left off (a `?step=<stepId>` link wins) and saves the position as they read.
  const topInset = useCallback(() => document.querySelector('header.outline')?.getBoundingClientRect().bottom ?? 0, []);
  useReadingPosition({ lessonId: id, data, mode, setMode, topInset });
  useEffect(() => { if (data) document.title = `${data.lesson.title} · Lerna`; }, [data?.lesson.title]); // eslint-disable-line react-hooks/exhaustive-deps

  const sqs = useMemo(() => [...(data?.sideQuestions ?? [])].sort((a, b) => a.createdAt - b.createdAt), [data?.sideQuestions]);
  const numbers = useMemo(() => Object.fromEntries(sqs.map((q, i) => [q.id, i + 1])), [sqs]);
  const visible = useMemo(() => sqs.filter((q) => q.state !== 'closed'), [sqs]);
  const openPins = visible.filter((q) => q.state === 'open');
  const collapsed = visible.filter((q) => q.state === 'collapsed');
  const closed = sqs.filter((q) => q.state === 'closed');
  // Anchors live in the lesson text: in Notes mode there is nothing to paint.
  const anchored = useMemo(() => (notesMode ? [] : visible.map((q) => ({ id: q.id, anchor: q.anchor, state: q.state }))), [visible, notesMode]);

  const messages = data?.messages ?? [];
  const layoutKey = `${mode}:${messages.length}:${messages.at(-1)?.id}:${turn?.text.length ?? -1}:${anchored.map((a) => a.id + a.state).join(',')}`;
  const notesKey = `${messages.length}:${data?.lesson.updatedAt ?? 0}:${data?.sideQuestions.length ?? 0}`;
  const N = useNotes(id, notesMode, !!turn || !!data?.busy, notesKey);
  const notes = N.notes;
  const geo = useAnchors(surfaceRef, anchored, layoutKey, hovered, draft);

  const onDraft = useCallback((r: Range | null) => setDraft(r), []);
  const access = useAccessAsk(id, L);
  const drop = useFileDrop(L.addFiles);
  const onAsk = useCallback(async (anchor: Anchor, question: string) => {
    setDrawer(true);
    const sid = await L.ask(anchor, question);
    if (sid) setFocusId(sid);
  }, [L.ask]); // eslint-disable-line react-hooks/exhaustive-deps

  const point = (e: React.MouseEvent) => {
    const b = surfaceRef.current!.getBoundingClientRect();
    return [e.clientX - b.left, e.clientY - b.top] as const;
  };
  const onColumnMove = (e: React.MouseEvent) => {
    const [x, y] = point(e);
    const id = hitTest(geo, x, y);
    if (id !== hovered) setHovered(id);
  };
  const onColumnClick = (e: React.MouseEvent) => {
    if (!window.getSelection()?.isCollapsed) return;
    const [x, y] = point(e);
    const id = hitTest(geo, x, y);
    if (!id) return;
    const q = sqs.find((s) => s.id === id);
    if (q?.state === 'collapsed') void L.setPinState(id, 'open');
    setDrawer(true);
    setFocusId(id);
  };

  if (L.notFound) return <main className="empty"><p>That lesson doesn’t exist.</p><Link href="/">All lessons</Link></main>;
  if (!data) return <main className="empty"><p className="muted">Opening the lesson…</p></main>;

  const lessonBusy = !!turn || data.busy;
  const serverWriting = data.busy && !turn;
  const streamingText = turn ? cleanStreamingText(turn.text) : '';
  // The last student message got no reply and nothing is running: the start or a turn failed.
  const unanswered = !lessonBusy && messages.at(-1)?.role === 'user';
  const started = messages.some((m) => m.role === 'teacher');

  return (
    <div className="lesson-page">
      <OutlineBar lesson={data.lesson} busy={lessonBusy} onSave={L.saveOutline} mode={mode} onMode={setMode}
        book={<BookMenu lessonId={id} book={data.book} onMove={L.moveToBook} folders={data.folders ?? []} foldersBusy={lessonBusy} onFoldersChange={L.saveFolders}
          files={data.files ?? []} onRemoveFile={L.removeFile} />} />
      <ErrorBanner error={L.error} onDismiss={L.dismissError} />

      {notesMode && (
        <div className="surface notes-surface">
          {notes
            ? <NotesView sections={notes.sections} numbers={numbers} questions={notes.questions} />
            : <main className="column notes">
                {N.failed
                  ? <div className="turn-failed" role="alert"><p>The notes couldn’t load.</p><button type="button" className="small" onClick={() => void N.retry()}>Retry</button></div>
                  : <p className="notes-empty">Opening the notes…</p>}
              </main>}
        </div>
      )}

      {/* Kept mounted (hidden) in Notes mode: the composer draft and the anchor observers survive the switch. */}
      <div ref={surfaceRef} className={`surface${drawer ? ' drawer-open' : ''}`} hidden={notesMode}>
        {paintFallback && visible.flatMap((q) => (geo[q.id]?.rects ?? []).map((r, i) => (
          <div
            key={`${q.id}-${i}`}
            className={`hl-box${q.state === 'collapsed' ? ' is-collapsed' : ''}${q.id === hovered ? ' is-hot' : ''}`}
            style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
          />
        )))}

        <CodeRunsContext.Provider value={runs}>
          <main className={`column${drop.dragging ? ' is-dropping' : ''}`} onMouseMove={onColumnMove} onMouseLeave={() => setHovered(null)} onClick={onColumnClick}
            {...drop.zone}>
            {messages.map((m) =>
              m.role === 'teacher'
                ? <Fragment key={m.id}><TeacherMessage id={m.id} content={m.content} /><ChangedFiles files={m.changedFiles} folders={data.folders} /></Fragment>
                : <div key={m.id} className="student"><span className="student-label">You</span><p>{m.content}</p></div>,
            )}
            {turn && (
              <>
                {turn.userText && <div className="student"><span className="student-label">You</span><p>{turn.userText}</p></div>}
                {streamingText.trim()
                  ? <TeacherMessage content={streamingText} streaming />
                  : <p className="writing">Lerna is thinking<span className="dots" aria-hidden /></p>}
              </>
            )}
            {serverWriting && <p className="writing">Lerna is writing<span className="dots" aria-hidden /></p>}
            {unanswered && (
              <div className="turn-failed" role="alert">
                <p>{started ? 'Lerna didn’t reply to that.' : 'Lerna couldn’t start.'}</p>
                <button type="button" className="small" onClick={() => void L.retryTurn()}>Retry</button>
              </div>
            )}
            {messages.length > 1 && !lessonBusy && (
              <p className="hint">Select any passage in the lesson to ask about it in the margin.</p>
            )}
            <Composer disabled={lessonBusy || access.held} status={access.status} onSend={access.send} draft={access.draft}
              above={composerAbove(access.bar, drop.status,
                closed.length > 0 && <HiddenPins closed={closed} numbers={numbers} onReopen={(sid) => { void L.setPinState(sid, 'open'); setFocusId(sid); }} />)} />
          </main>

          {collapsed.map((q) => {
            const rects = geo[q.id]?.rects;
            const last = rects?.[rects.length - 1];
            if (!last) return null;
            return (
              <button
                key={q.id}
                type="button"
                className={`marker${q.id === hovered ? ' is-hot' : ''}`}
                style={{ left: last.left + last.width + 2, top: last.top - 6 }}
                onClick={() => { void L.setPinState(q.id, 'open'); setFocusId(q.id); setDrawer(true); }}
                onMouseEnter={() => setHovered(q.id)}
                onMouseLeave={() => setHovered(null)}
                title={`Reopen: ${q.question}`}
                aria-label={`Reopen side question ${numbers[q.id]}`}
              >
                {numbers[q.id]}
              </button>
            );
          })}

          <PinGutter
            pins={openPins}
            numbers={numbers}
            geo={geo}
            turns={data.sideTurns}
            folders={data.folders ?? []}
            streams={sideStreams}
            hoveredId={hovered}
            focusId={focusId}
            onHover={setHovered}
            onState={(sid, s) => void L.setPinState(sid, s)}
            onFollowUp={(sid, t) => void L.followUp(sid, t)}
          />
        </CodeRunsContext.Provider>

        {!notesMode && <SelectionPopover surfaceRef={surfaceRef} onDraft={onDraft} onAsk={onAsk} />}
      </div>

      {!notesMode && openPins.length > 0 && (
        <button type="button" className="drawer-toggle" onClick={() => setDrawer((d) => !d)} aria-expanded={drawer}>
          {drawer ? 'Hide notes' : `Notes · ${openPins.length}`}
        </button>
      )}
    </div>
  );
}
