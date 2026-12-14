import type { LessonView } from '@/lib/types';

export type LandOn =
  | { kind: 'step'; stepId: string }
  | { kind: 'message'; messageId: string; offset: number; mode: 'lesson' | 'notes' }
  | { kind: 'top'; mode: 'lesson' | 'notes' };

/** Where a lesson opens: ?step=, then a teacher reply newer than last seen, then the saved place, then the top. */
export function landOn(
  view: LessonView | null,
  messages: { id?: string; role: 'user' | 'teacher' }[],
  stepParam: string | null,
): LandOn {
  if (stepParam) return { kind: 'step', stepId: stepParam };
  const mode = view?.mode ?? 'lesson';
  if (!view) return { kind: 'top', mode };

  if (view.seenMessageId) {
    const seenAt = messages.findIndex((m) => m.id === view.seenMessageId);
    if (seenAt >= 0) {
      const fresh = messages.slice(seenAt + 1).find((m) => m.role === 'teacher' && m.id);
      if (fresh?.id) return { kind: 'message', messageId: fresh.id, offset: 0, mode: 'lesson' };
    }
  }
  if (view.messageId && messages.some((m) => m.id === view.messageId)) {
    return { kind: 'message', messageId: view.messageId, offset: view.offset, mode };
  }
  return { kind: 'top', mode };
}

/** The first [data-message-id] element whose bottom is below `topInset`, and how far the inset line sits into it (0–1). */
export function capturePosition(root: ParentNode, topInset: number): { messageId: string; offset: number } | null {
  for (const el of Array.from(root.querySelectorAll('[data-message-id]'))) {
    const r = el.getBoundingClientRect();
    if (r.bottom <= topInset) continue;
    const id = el.getAttribute('data-message-id');
    if (!id) continue;
    const offset = r.height > 0 ? Math.min(1, Math.max(0, (topInset - r.top) / r.height)) : 0;
    return { messageId: id, offset };
  }
  return null;
}

/** The scrollY that puts `offset` of the element at `topInset`. */
export function scrollTargetFor(el: Element, offset: number, topInset: number, scrollY: number): number {
  const r = el.getBoundingClientRect();
  return Math.max(0, scrollY + r.top + offset * r.height - topInset);
}
