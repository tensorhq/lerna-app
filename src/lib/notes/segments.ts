import type { Message, OutlineStep, Segment } from '../types';

/**
 * Splits a teacher reply into per-step segments and applies its step-done markers.
 *
 * Text before marker n belongs to the step that was current; after step n is marked done, the
 * following text belongs to the first step still not done. With every step done, text goes to the
 * last step. Out-of-range markers are ignored, empty segments dropped, and an empty outline gives
 * no segments. `clean` and the marker offsets come from `extractStepDone`; the input outline is not
 * mutated.
 */
export function segmentReply(
  clean: string,
  markers: { n: number; at: number }[],
  outline: OutlineStep[],
  currentStep: number,
): { segments: Segment[]; outline: OutlineStep[] } {
  const next = outline.map((s) => ({ ...s }));
  if (next.length === 0) return { segments: [], outline: next };
  const clamp = (i: number) => Math.min(Math.max(i, 0), next.length - 1);
  const segments: Segment[] = [];
  let step = clamp(currentStep);
  let start = 0;
  const push = (end: number) => {
    if (end > start) segments.push({ stepId: next[step].id, start, end });
    start = Math.max(start, end);
  };
  for (const { n, at } of markers) {
    if (!Number.isInteger(n) || n < 1 || n > next.length) continue;
    push(Math.min(Math.max(at, start), clean.length));
    next[n - 1].done = true;
    const idx = next.findIndex((s) => !s.done);
    step = idx === -1 ? next.length - 1 : idx;
  }
  push(clean.length);
  return { segments, outline: next };
}

/** The id of the first teacher message (by seq) with a segment for `stepId`, or null. */
export function firstMessageOfStep(messages: Message[], stepId: string): string | null {
  const hit = [...messages].sort((a, b) => a.seq - b.seq)
    .find((m) => m.role === 'teacher' && m.segments?.some((s) => s.stepId === stepId));
  return hit?.id ?? null;
}
