'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBanner } from '@/components/ErrorBanner';
import { HighlightBoxes, LernaColumn, NotesPane, PinMarkers, surfacePointer } from '@/components/LernaColumn';
import { OutlineBar } from '@/components/OutlineBar';
import { BookMenu } from '@/components/BookPicker';
import { PinGutter } from '@/components/PinGutter';
import { SelectionPopover } from '@/components/SelectionPopover';
import { supportsHighlights, useAnchors } from '@/components/useAnchors';
import type { LessonState } from '@/components/useLesson';
import { CodeRunsContext, useCodeRuns } from '@/components/useCodeRuns';
import { useNotes } from '@/components/useNotes';
import { PaperGlance } from '@/components/paper/PaperGlance';
import { PaperLinksContext, type PaperLinkHit, type PaperLinks } from '@/components/paper/PaperLinks';
import { PaperView, type PaperStatus, type PaperViewHandle, type RevealTarget } from '@/components/paper/PaperView';
import { PaperToolbar } from '@/components/paper/PaperToolbar';
import { usePaperPosition } from '@/components/paper/usePaperPosition';
import { paperLinkify } from '@/lib/paper/links';
import { resolveTarget } from '@/lib/paper/quote';
import { isMessageAnchor, isPaperAnchor, type Anchor, type SideQuestion } from '@/lib/types';

const NO_CELLS: never[] = [];

/** The quote a hit stands for, so the PDF can re-find it in its text layer (offsets from pages.json drift there). */
function quoteOf(pages: string[], target: string, hit: { page: number; start: number; end: number }): string {
  if (target.startsWith('q/')) {
    try { return decodeURIComponent(target.slice(2)); } catch { /* fall through */ }
  }
  return pages[hit.page - 1]?.slice(hit.start, hit.end) ?? '';
}

/**
 * A paper lesson: the PDF (with pins on its passages in a gutter beside it) and Lerna's column on the
 * right (replies with links into the paper, pins on replies opening inline under them, the composer).
 * Below 1200 px Lerna's column is a drawer.
 */
/** The pin gutter beside the pages: its width, the gap before it, and the room after it. */
const GUTTER_W = 260, GUTTER_GAP = 24, GUTTER_PAD = 16;

export function PaperLesson({ id, L }: { id: string; L: LessonState }) {
  const data = L.data!;
  const paper = data.paper!;
  const { sideStreams } = L;
  const lessonCode = useMemo(() => ({ messages: data.messages, sideQuestions: data.sideQuestions, sideTurns: data.sideTurns }),
    [data.messages, data.sideQuestions, data.sideTurns]);
  const runs = useCodeRuns(id, data.cells ?? NO_CELLS, lessonCode);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<PaperViewHandle>(null);

  const [hovered, setHovered] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [paperDraft, setPaperDraft] = useState<Range | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [paintFallback, setPaintFallback] = useState(false);
  const [mode, setMode] = useState<'lesson' | 'notes'>(() => data.view?.mode ?? 'lesson');
  const notesMode = mode === 'notes';
  /** The PDF's latest layout (a zoom, a page's text layer); null until the PDF has laid out. */
  const [paperLayout, setPaperLayout] = useState<string | null>(null);
  const ready = paperLayout !== null;
  const [status, setStatus] = useState<PaperStatus | null>(null);
  const readyRef = useRef(ready); readyRef.current = ready;
  const pendingReveal = useRef<RevealTarget | null>(null);

  useEffect(() => { setPaintFallback(!supportsHighlights()); }, []);
  useEffect(() => {
    if (!focusId) return;
    const t = setTimeout(() => setFocusId(null), 1800);
    return () => clearTimeout(t);
  }, [focusId]);
  useEffect(() => { document.title = `${data.lesson.title} · Lerna`; }, [data.lesson.title]);

  const view = data.view;
  const initial = useMemo(() => (view?.paperPage != null ? { page: view.paperPage, offset: view.paperOffset } : null),
    [view?.paperPage, view?.paperOffset]); // eslint-disable-line react-hooks/exhaustive-deps
  usePaperPosition({ lessonId: id, scrollerRef, ready, initial, mode });

  const onLayout = useCallback((key: string) => setPaperLayout(key), []);
  // A link clicked before the PDF had laid out is revealed once it has.
  useEffect(() => {
    if (!ready || !pendingReveal.current) return;
    const hit = pendingReveal.current;
    pendingReveal.current = null;
    viewRef.current?.reveal(hit);
  }, [ready]);

  // The paper's page texts, for resolving links. Until they arrive, links are plain text.
  const [pages, setPages] = useState<string[] | null>(null);
  useEffect(() => {
    let dead = false;
    fetch(`/api/papers/${encodeURIComponent(paper.id)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { pages?: string[] } | null) => { if (!dead && Array.isArray(b?.pages)) setPages(b.pages); })
      .catch(() => {});
    return () => { dead = true; };
  }, [paper.id]);

  const openHit = useCallback((hit: RevealTarget) => {
    setDrawer(false); // narrow: show the paper
    if (!readyRef.current) { pendingReveal.current = hit; return; }
    viewRef.current?.reveal(hit);
  }, []);
  const links = useMemo<PaperLinks | null>(() => {
    if (!pages) return null;
    const cache = new Map<string, RevealTarget | null>();
    return {
      resolve(target) {
        if (cache.has(target)) return cache.get(target)!;
        const hit = resolveTarget(pages, target);
        const out: RevealTarget | null = hit && 'start' in hit ? { ...hit, quote: quoteOf(pages, target, hit) } : hit;
        cache.set(target, out);
        return out;
      },
      open: (hit: PaperLinkHit) => openHit(hit),
    };
  }, [pages, openHit]);

  const sqs = useMemo(() => [...data.sideQuestions].sort((a, b) => a.createdAt - b.createdAt), [data.sideQuestions]);
  const numbers = useMemo(() => Object.fromEntries(sqs.map((q, i) => [q.id, i + 1])), [sqs]);
  const paperQs = useMemo(() => sqs.filter((q) => isPaperAnchor(q.anchor) && q.state !== 'closed'), [sqs]);
  const coachQs = useMemo(() => sqs.filter((q) => isMessageAnchor(q.anchor) && q.state !== 'closed'), [sqs]);
  const closed = sqs.filter((q) => q.state === 'closed');
  const openPaperPins = paperQs.filter((q) => q.state === 'open');
  const gutterOpen = openPaperPins.length > 0;
  const collapsedPaper = paperQs.filter((q) => q.state === 'collapsed');
  // Anchors live in the lesson's text: in Notes mode there is nothing to paint.
  const anchoredPaper = useMemo(() => (notesMode ? [] : paperQs.map((q) => ({ id: q.id, anchor: q.anchor, state: q.state }))), [paperQs, notesMode]);

  const messages = data.messages;
  const pinKey = (a: { id: string; state: string }[]) => a.map((p) => p.id + p.state).join(',');
  const paperKey = `${mode}:${paperLayout}:${pinKey(anchoredPaper)}`;
  const paperGeo = useAnchors(paperRef, anchoredPaper, paperKey, hovered, paperDraft, 'pp');

  const notesKey = `${messages.length}:${data.lesson.updatedAt}:${data.sideQuestions.length}`;
  const N = useNotes(id, notesMode, !!L.turn || data.busy, notesKey);

  const onPaperDraft = useCallback((r: Range | null) => setPaperDraft(r), []);
  const onAsk = useCallback(async (anchor: Anchor, question: string) => {
    if (!isPaperAnchor(anchor)) setDrawer(true);
    const sid = await L.ask(anchor, question);
    if (sid) setFocusId(sid);
  }, [L.ask]); // eslint-disable-line react-hooks/exhaustive-deps

  const setPin = (sid: string, s: SideQuestion['state']) => void L.setPinState(sid, s);
  const reopen = (sid: string) => {
    setPin(sid, 'open');
    setFocusId(sid);
    const q = sqs.find((x) => x.id === sid);
    if (q && !isPaperAnchor(q.anchor)) setDrawer(true);
  };

  const lessonBusy = !!L.turn || data.busy;

  return (
    <div className="lesson-page paper-lesson-page">
      <OutlineBar lesson={data.lesson} busy={lessonBusy} onSave={L.saveOutline} mode={mode} onMode={setMode}
        book={<BookMenu lessonId={id} book={data.book} onMove={L.moveToBook} folders={data.folders ?? []} foldersBusy={lessonBusy} onFoldersChange={L.saveFolders}
          files={data.files ?? []} onRemoveFile={L.removeFile} />} />
      <ErrorBanner error={L.error} onDismiss={L.dismissError} />

      {notesMode && <NotesPane N={N} numbers={numbers} header={N.notes?.paper ? <PaperGlance {...N.notes.paper} /> : undefined} />}

      {/* Kept laid out (invisible) in Notes mode: the PDF keeps its place, the composer its draft. */}
      <div className={`paper-lesson${notesMode ? ' is-away' : ''}`} inert={notesMode}>
        <PaperLinksContext.Provider value={links}>
          <CodeRunsContext.Provider value={runs}>
            <div className="paper-main">
            <PaperToolbar status={status} view={viewRef} />
            <div ref={scrollerRef} className="paper-scroller">
              {/* The pin gutter takes room only while the paper has open pins; otherwise the pages get it. */}
              <div ref={paperRef} className={`paper-surface${gutterOpen ? ' has-pins' : ''}`}
                style={gutterOpen ? { gridTemplateColumns: `minmax(min-content, 1fr) ${GUTTER_W}px`, columnGap: GUTTER_GAP, paddingRight: GUTTER_PAD } : undefined}
                {...surfacePointer(paperRef, paperGeo, hovered, setHovered, (sid) => {
                  if (sqs.find((s) => s.id === sid)?.state === 'collapsed') setPin(sid, 'open');
                  setFocusId(sid);
                })}>
                {paintFallback && <HighlightBoxes pins={paperQs} geo={paperGeo} hovered={hovered} />}
                <PaperView ref={viewRef} paperId={paper.id} scrollerRef={scrollerRef} onLayout={onLayout}
                  reserve={gutterOpen ? GUTTER_W + GUTTER_GAP + GUTTER_PAD : 0} onStatus={setStatus} />
                <PinMarkers pins={collapsedPaper} geo={paperGeo} numbers={numbers} hovered={hovered} onHover={setHovered}
                  onReopen={(sid) => { setPin(sid, 'open'); setFocusId(sid); }} />
                {gutterOpen && <PinGutter
                  pins={openPaperPins}
                  numbers={numbers}
                  geo={paperGeo}
                  turns={data.sideTurns}
                  folders={data.folders ?? []}
                  streams={sideStreams}
                  hoveredId={hovered}
                  focusId={focusId}
                  onHover={setHovered}
                  onState={(sid, s) => setPin(sid, s)}
                  onFollowUp={(sid, t) => void L.followUp(sid, t)}
                  linkify
                />}
                {!notesMode && <SelectionPopover surfaceRef={paperRef} onDraft={onPaperDraft} onAsk={onAsk} />}
              </div>
            </div>
            </div>

            <LernaColumn L={L} drawer={drawer} mode={mode} pins={coachQs} closed={closed} numbers={numbers}
              hovered={hovered} setHovered={setHovered} focusId={focusId} setFocusId={setFocusId} paintFallback={paintFallback}
              onAsk={onAsk} onReopen={reopen} linkify={paperLinkify} relayout={pages ? '1' : '0'}
              hint="Select any passage in the paper or here to ask about it." />
          </CodeRunsContext.Provider>
        </PaperLinksContext.Provider>
      </div>

      {!notesMode && (
        <button type="button" className="lerna-toggle" onClick={() => setDrawer((d) => !d)} aria-expanded={drawer}>
          {drawer ? 'Hide Lerna' : 'Lerna'}
        </button>
      )}
    </div>
  );
}
