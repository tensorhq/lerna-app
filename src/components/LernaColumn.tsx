'use client';

import { Fragment, memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Composer, composerAbove } from '@/components/Composer';
import { HiddenPins } from '@/components/HiddenPins';
import { NotesView } from '@/components/NotesView';
import { ChangedFiles } from '@/components/FolderList';
import { SelectionPopover } from '@/components/SelectionPopover';
import { TeacherMessage } from '@/components/TeacherMessage';
import { hitTest, useAnchors, type AnchorGeo } from '@/components/useAnchors';
import type { LessonState } from '@/components/useLesson';
import type { useNotes } from '@/components/useNotes';
import { InlinePins } from '@/components/paper/InlinePins';
import { useAccessAsk } from '@/components/files/AccessBar';
import { useFileDrop } from '@/components/files/DropZone';
import { cleanStreamingText } from '@/lib/client/text';
import { isMessageAnchor, type Anchor, type SideQuestion } from '@/lib/types';

/**
 * What a paper lesson and a repo lesson share: Lerna's column (replies, pins on replies inline under them,
 * the composer), the notes pane, and the pin paint and pointer handling on a reading surface.
 */

const same = (s: string) => s;

/** One of Lerna's finished replies, its text passed through `linkify` (memoized: same text → same DOM). */
const LernaReply = memo(function LernaReply({ id, content, linkify }: { id: string; content: string; linkify: (s: string) => string }) {
  const text = useMemo(() => linkify(content), [content, linkify]);
  return <TeacherMessage id={id} content={text} />;
});

/** Fallback paint (no CSS Custom Highlight API): boxes behind/over the anchored text. */
export function HighlightBoxes({ pins, geo, hovered }: { pins: SideQuestion[]; geo: Record<string, AnchorGeo>; hovered: string | null }) {
  return <>{pins.flatMap((q) => (geo[q.id]?.rects ?? []).map((r, i) => (
    <div
      key={`${q.id}-${i}`}
      className={`hl-box${q.state === 'collapsed' ? ' is-collapsed' : ''}${q.id === hovered ? ' is-hot' : ''}`}
      style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
    />
  )))}</>;
}

/** Numbered markers after collapsed pins' passages; a click reopens the pin. */
export function PinMarkers({ pins, geo, numbers, hovered, onHover, onReopen }: {
  pins: SideQuestion[]; geo: Record<string, AnchorGeo>; numbers: Record<string, number>; hovered: string | null;
  onHover: (id: string | null) => void; onReopen: (id: string) => void;
}) {
  return <>{pins.map((q) => {
    const rects = geo[q.id]?.rects;
    const last = rects?.[rects.length - 1];
    if (!last) return null;
    return (
      <button
        key={q.id}
        type="button"
        className={`marker${q.id === hovered ? ' is-hot' : ''}`}
        style={{ left: last.left + last.width + 2, top: last.top - 6 }}
        onClick={(e) => { e.stopPropagation(); onReopen(q.id); }}
        onMouseEnter={() => onHover(q.id)}
        onMouseLeave={() => onHover(null)}
        title={`Reopen: ${q.question}`}
        aria-label={`Reopen side question ${numbers[q.id]}`}
      >
        {numbers[q.id]}
      </button>
    );
  })}</>;
}

/** Hover and click on highlighted passages of one surface; `onHit` gets the clicked pin. */
export function surfacePointer(surface: RefObject<HTMLElement | null>, geo: Record<string, AnchorGeo>, hovered: string | null,
  setHovered: (id: string | null) => void, onHit: (id: string) => void) {
  const at = (e: React.MouseEvent) => {
    const b = surface.current!.getBoundingClientRect();
    return hitTest(geo, e.clientX - b.left, e.clientY - b.top);
  };
  return {
    onMouseMove: (e: React.MouseEvent) => { const h = at(e); if (h !== hovered) setHovered(h); },
    onMouseLeave: () => setHovered(null),
    onClick: (e: React.MouseEvent) => {
      if (!window.getSelection()?.isCollapsed) return;
      if ((e.target as Element).closest?.('form.ask, .gutter, .marker, .inline-pins, .composer')) return;
      const sid = at(e);
      if (sid) onHit(sid);
    },
  };
}

/** The notes of a lesson in Notes mode (`header`: end matter shown first, e.g. "Paper at a glance"). */
export function NotesPane({ N, numbers, header }: { N: ReturnType<typeof useNotes>; numbers: Record<string, number>; header?: ReactNode }) {
  const notes = N.notes;
  return (
    <div className="surface notes-surface">
      {notes
        ? <NotesView sections={notes.sections} numbers={numbers} questions={notes.questions} header={header} />
        : <main className="column notes">
            {N.failed
              ? <div className="turn-failed" role="alert"><p>The notes couldn’t load.</p><button type="button" className="small" onClick={() => void N.retry()}>Retry</button></div>
              : <p className="notes-empty">Opening the notes…</p>}
          </main>}
    </div>
  );
}

/**
 * Lerna's column beside the source (a drawer below 1200 px): the thread, side questions on replies inline
 * under them, hidden pins and the composer. `pins` are the open/collapsed pins on Lerna's replies;
 * `relayout` is anything that changes the replies' layout from outside (links resolving).
 */
export function LernaColumn({
  L, drawer, mode, pins, closed, elsewhere, numbers, hovered, setHovered, focusId, setFocusId, paintFallback, onAsk, onReopen,
  linkify = same, relayout = '', hint,
}: {
  L: LessonState;
  drawer: boolean;
  mode: 'lesson' | 'notes';
  pins: SideQuestion[];
  closed: SideQuestion[];
  /** Repo lessons: pins on files other than the open one. */
  elsewhere?: SideQuestion[];
  numbers: Record<string, number>;
  hovered: string | null;
  setHovered: (id: string | null) => void;
  focusId: string | null;
  setFocusId: (id: string | null) => void;
  paintFallback: boolean;
  onAsk: (anchor: Anchor, question: string) => void;
  onReopen: (id: string) => void;
  linkify?: (s: string) => string;
  relayout?: string;
  hint: string;
}) {
  const data = L.data!;
  const { turn, sideStreams } = L;
  const notesMode = mode === 'notes';
  const scrollRef = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Range | null>(null);

  const byMessage = useMemo(() => {
    const out: Record<string, SideQuestion[]> = {};
    for (const q of pins) if (isMessageAnchor(q.anchor)) (out[q.anchor.messageId] ??= []).push(q);
    return out;
  }, [pins]);
  // Anchors live in the lesson's text: in Notes mode there is nothing to paint.
  const anchored = useMemo(() => (notesMode ? [] : pins.map((q) => ({ id: q.id, anchor: q.anchor, state: q.state }))), [pins, notesMode]);
  const messages = data.messages;
  const key = `${mode}:${messages.length}:${messages.at(-1)?.id}:${turn?.text.length ?? -1}:${relayout}:${anchored.map((p) => p.id + p.state).join(',')}`;
  const geo = useAnchors(colRef, anchored, key, hovered, draft, 'mg');
  const onDraft = useCallback((r: Range | null) => setDraft(r), []);
  const access = useAccessAsk(data.lesson.id, L);
  const drop = useFileDrop(L.addFiles);

  // Lerna's column lands on the newest message: on open, when a turn starts, and on every new reply.
  const newest = turn ? `turn:${messages.length}` : messages.at(-1)?.id ?? '';
  useLayoutEffect(() => {
    const scroller = scrollRef.current, col = colRef.current;
    if (!scroller || !col) return;
    const items = col.querySelectorAll<HTMLElement>('.paper-coach-thread > .student, .paper-coach-thread > article.teacher');
    const last = items[items.length - 1];
    if (!last) return;
    scroller.scrollTop += last.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
  }, [newest]);

  const setPin = (sid: string, s: SideQuestion['state']) => void L.setPinState(sid, s);
  const lessonBusy = !!turn || data.busy;
  const serverWriting = data.busy && !turn;
  const streamingText = turn ? linkify(cleanStreamingText(turn.text)) : '';
  const unanswered = !lessonBusy && messages.at(-1)?.role === 'user';
  const started = messages.some((m) => m.role === 'teacher');

  return (
    <div ref={scrollRef} className={`paper-coach${drawer ? ' is-open' : ''}${drop.dragging ? ' is-dropping' : ''}`} role="region" aria-label="Lerna" {...drop.zone}>
      <div ref={colRef} className="paper-coach-inner" {...surfacePointer(colRef, geo, hovered, setHovered, (sid) => {
        if (pins.find((s) => s.id === sid)?.state === 'collapsed') setPin(sid, 'open');
        setFocusId(sid);
      })}>
        {paintFallback && <HighlightBoxes pins={pins} geo={geo} hovered={hovered} />}
        <div className="paper-coach-thread">
          {messages.map((m) =>
            m.role === 'teacher'
              ? (
                <Fragment key={m.id}>
                  <LernaReply id={m.id} content={m.content} linkify={linkify} />
                  <ChangedFiles files={m.changedFiles} folders={data.folders} />
                  <InlinePins
                    pins={byMessage[m.id] ?? []}
                    numbers={numbers}
                    turns={data.sideTurns}
                    folders={data.folders ?? []}
                    streams={sideStreams}
                    hoveredId={hovered}
                    focusId={focusId}
                    onHover={setHovered}
                    onState={setPin}
                    onFollowUp={(sid, t) => void L.followUp(sid, t)}
                  />
                </Fragment>
              )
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
          {messages.length > 1 && !lessonBusy && <p className="hint">{hint}</p>}
        </div>
        <Composer disabled={lessonBusy || access.held} status={access.status} onSend={access.send} draft={access.draft}
          above={composerAbove(access.bar, drop.status,
            (closed.length > 0 || (elsewhere?.length ?? 0) > 0) && <HiddenPins closed={closed} elsewhere={elsewhere} numbers={numbers} onReopen={onReopen} />)} />
        {!notesMode && <SelectionPopover surfaceRef={colRef} onDraft={onDraft} onAsk={onAsk} />}
      </div>
    </div>
  );
}
