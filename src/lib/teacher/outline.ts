const BLOCK = /```outline\s*\n([\s\S]*?)```/;
const MAX_STEPS = 8;

export function parseOutline(text: string, maxSteps = MAX_STEPS): { intro: string; steps: string[] } | null {
  const m = BLOCK.exec(text);
  if (!m) return null;
  let arr: unknown;
  try { arr = JSON.parse(m[1]); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  const steps = arr.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean).slice(0, maxSteps);
  if (steps.length === 0) return null;
  return { intro: text.replace(BLOCK, '').trim(), steps };
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A short random id for an outline step (stable across plan edits). */
export function newStepId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join('');
}

/**
 * Strips `<step-done n="K"/>` markers. K is 1-based, returned as written; callers convert to 0-based
 * indexes. `markers[i].at` is where the marker stood, as an offset into `clean`.
 */
export function extractStepDone(text: string): { clean: string; doneSteps: number[]; markers: { n: number; at: number }[] } {
  const doneSteps: number[] = [];
  const markers: { n: number; at: number }[] = [];
  let removed = 0;
  const clean = text.replace(/<step-done\s+n="(\d+)"\s*\/>/g, (m: string, n: string, offset: number) => {
    doneSteps.push(Number(n));
    markers.push({ n: Number(n), at: offset - removed });
    removed += m.length;
    return '';
  });
  return { clean, doneSteps, markers };
}
