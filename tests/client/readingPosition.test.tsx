// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useReadingPosition } from '@/components/useReadingPosition';
import type { LessonData } from '@/components/useLesson';
import type { LessonView } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const msgs = [
  { id: 'm1', role: 'teacher', seq: 1, content: 'a', segments: [{ stepId: 's1' }] },
  { id: 'm2', role: 'teacher', seq: 2, content: 'b', segments: [{ stepId: 's2' }] },
  { id: 'm3', role: 'teacher', seq: 3, content: 'c', segments: [{ stepId: 's3' }] },
];
const mkData = (view: LessonView | null): LessonData => ({ lesson: { id: 'L1' }, messages: msgs, view } as unknown as LessonData);
const view = (over: Partial<LessonView> = {}): LessonView => ({ messageId: 'm2', offset: 0.5, mode: 'lesson', seenMessageId: 'm3', paperPage: null, paperOffset: 0, repoPath: null, repoLine: null, updatedAt: 1, ...over });

let setModeOut: (m: 'lesson' | 'notes') => void = () => {};
function Harness({ data, lessonId = 'L1' }: { data: LessonData; lessonId?: string }) {
  const [mode, setMode] = useState<'lesson' | 'notes'>('lesson');
  setModeOut = setMode;
  useReadingPosition({ lessonId, data, mode, setMode, topInset: () => 50 });
  return <div><header className="outline" />{msgs.map((m) => <article key={m.id} data-message-id={m.id} />)}</div>;
}

let root: Root | null = null;
let fetchMock: ReturnType<typeof vi.fn>;
let scrollTo: ReturnType<typeof vi.fn>;
let scrollIntoView: ReturnType<typeof vi.fn>;
// Message i occupies [i*1000 - scrollY, i*1000 + 1000 - scrollY) in the viewport.
let scrollY = 0;

function mount(data: LessonData) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<Harness data={data} />); });
  act(() => { vi.advanceTimersByTime(100); }); // two frames
}
const puts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT');
const scrollTo_ = (y: number) => { scrollY = y; window.dispatchEvent(new Event('scroll')); };

beforeEach(() => {
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
  vi.useFakeTimers();
  scrollY = 0;
  fetchMock = vi.fn(async () => new Response('{"ok":true}'));
  vi.stubGlobal('fetch', fetchMock);
  scrollTo = vi.fn((o: { top: number }) => { scrollY = o.top; });
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView as unknown as typeof Element.prototype.scrollIntoView;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const i = Number(this.getAttribute('data-message-id')?.slice(1)) - 1;
    if (Number.isNaN(i)) return { top: 0, bottom: 50, height: 50, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON() {} };
    const top = i * 1000 - scrollY;
    return { top, bottom: top + 1000, height: 1000, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} };
  };
  window.history.replaceState({}, '', '/lessons/L1');
});
afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('useReadingPosition', () => {
  it('restores the saved message on open', () => {
    mount(mkData(view({ seenMessageId: 'm2' }))); // m3 is new -> opens m3
    expect(scrollTo).toHaveBeenCalledWith({ top: 2000 - 50, behavior: 'instant' });
  });

  it('restores the saved offset when nothing is new', () => {
    mount(mkData(view({ seenMessageId: 'm3' })));
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000 + 500 - 50, behavior: 'instant' });
  });

  it('restore does not trigger a save', () => {
    mount(mkData(view({ seenMessageId: 'm3' })));
    act(() => { scrollTo_(1450); }); // the scroll event the restore causes
    act(() => { vi.advanceTimersByTime(2000); });
    expect(puts()).toHaveLength(0);
  });

  it('saves 1 s after scrolling stops with JSON headers', () => {
    mount(mkData(null));
    act(() => { vi.advanceTimersByTime(600); }); // restore grace over
    act(() => { scrollTo_(1050); });
    act(() => { vi.advanceTimersByTime(900); });
    expect(puts()).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(200); });
    expect(puts()).toHaveLength(1);
    const [url, init] = puts()[0];
    expect(url).toBe('/api/lessons/L1/view');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ messageId: 'm2', offset: 0.1, mode: 'lesson', seenMessageId: 'm3' });
  });

  it('mode switch saves immediately and keeps the lesson position', () => {
    mount(mkData(view({ seenMessageId: 'm3' })));
    act(() => { vi.advanceTimersByTime(600); });
    act(() => { setModeOut('notes'); });
    expect(puts()).toHaveLength(1);
    expect(JSON.parse(puts()[0][1].body)).toEqual({ messageId: 'm2', offset: 0.5, mode: 'notes', seenMessageId: 'm3' });
  });

  it('pagehide saves with keepalive', () => {
    mount(mkData(null));
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(puts()).toHaveLength(1);
    expect(puts()[0][1].keepalive).toBe(true);
  });

  it('step link wins and is not overwritten until the user scrolls', () => {
    window.history.replaceState({}, '', '/lessons/L1?step=s3');
    mount(mkData(view()));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => { scrollTo_(2000); }); // restore-caused scroll
    act(() => { vi.advanceTimersByTime(2000); });
    expect(puts()).toHaveLength(0);
    act(() => { window.dispatchEvent(new Event('wheel')); scrollTo_(2100); });
    act(() => { vi.advanceTimersByTime(1100); });
    expect(puts()).toHaveLength(1);
  });

  it('step link saves the step message at offset 0 on pagehide', () => {
    scrollIntoView.mockImplementation(function (this: Element) { scrollY = (Number(this.getAttribute('data-message-id')?.slice(1)) - 1) * 1000 - 50; });
    window.history.replaceState({}, '', '/lessons/L1?step=s3');
    mount(mkData(view()));
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(JSON.parse(puts()[0][1].body)).toMatchObject({ messageId: 'm3', offset: 0 });
  });

  it('an unknown step falls back to the saved place', () => {
    window.history.replaceState({}, '', '/lessons/L1?step=nope');
    mount(mkData(view({ seenMessageId: 'm3' })));
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000 + 500 - 50, behavior: 'instant' });
  });

  it('drops ?step= from the URL after landing, keeping the rest', () => {
    window.history.replaceState({}, '', '/lessons/L1?a=1&step=s3#x');
    mount(mkData(view()));
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/lessons/L1?a=1#x');
  });

  it('pointerdown (scrollbar drag) ends the restore grace period', () => {
    mount(mkData(view({ seenMessageId: 'm3' })));
    act(() => { window.dispatchEvent(new Event('pointerdown')); scrollTo_(1050); });
    act(() => { vi.advanceTimersByTime(1100); });
    expect(puts()).toHaveLength(1);
  });

  it('many scroll events in one frame capture once', () => {
    mount(mkData(null));
    act(() => { vi.advanceTimersByTime(600); });
    const spy = vi.spyOn(document, 'querySelectorAll');
    act(() => { for (let y = 1000; y < 1010; y++) scrollTo_(y); });
    expect(spy).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(20); });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('a lesson id change does not land or save with the old lesson data', () => {
    mount(mkData(null));
    act(() => { vi.advanceTimersByTime(600); });
    act(() => { scrollTo_(1050); }); // pending save for L1
    act(() => { root!.render(<Harness data={mkData(view())} lessonId="L2" />); }); // L2 id, still L1 data
    act(() => { vi.advanceTimersByTime(3000); });
    expect(puts().map(([u]) => u)).toEqual(['/api/lessons/L1/view']);
    expect(scrollTo).not.toHaveBeenCalled();
    const b = { ...mkData(view({ seenMessageId: 'm3' })), lesson: { id: 'L2' } } as unknown as LessonData;
    act(() => { root!.render(<Harness data={b} lessonId="L2" />); });
    act(() => { vi.advanceTimersByTime(100); });
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('unmounting before the frames run does not scroll', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => { root!.render(<Harness data={mkData(view())} />); });
    act(() => { root!.unmount(); });
    root = null;
    act(() => { vi.advanceTimersByTime(1000); });
    expect(scrollTo).not.toHaveBeenCalled();
    expect(puts()).toHaveLength(0);
  });
});
