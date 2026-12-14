/**
 * `lerna://lesson/<id>?step=<stepId>` links (PDF back-links, spec decision 8). Electron-free, unit-tested.
 * The id and step end up in an app URL, so both must be plain id characters after decoding: no `/`, `?`,
 * `#`, `&`, `.` or spaces can reach the path or query.
 */
export type LessonLink = { id: string; step: string | null };

const SAFE = /^[A-Za-z0-9_-]{1,128}$/;
const LINK = /^lerna:\/\/lesson\/([^/?#]+)\/?(?:\?([^#]*))?(?:#.*)?$/;

function decode(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

export function parseLessonLink(url: string): LessonLink | null {
  const m = LINK.exec(url);
  if (!m) return null;
  const id = decode(m[1]);
  if (!id || !SAFE.test(id)) return null;
  const rawStep = new URLSearchParams(m[2] ?? '').get('step');
  if (!rawStep) return { id, step: null };
  return SAFE.test(rawStep) ? { id, step: rawStep } : null;
}

/** The app path for a parsed (already validated) link. */
export function lessonPath(link: LessonLink): string {
  return `/lessons/${link.id}${link.step ? `?step=${link.step}` : ''}`;
}

/** A `lerna://` URL passed on the command line (second-instance argv; Windows/Linux style launches). */
export function findLinkInArgv(argv: readonly string[]): string | null {
  return argv.find((a) => a.startsWith('lerna://')) ?? null;
}
