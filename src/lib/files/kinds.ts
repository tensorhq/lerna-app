export type FileKind = 'image' | 'pdf' | 'text';

const MAX_NAME = 120;
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

function startsWith(head: Buffer, bytes: number[], at = 0): boolean {
  return head.length >= at + bytes.length && bytes.every((b, i) => head[at + i] === b);
}

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

function imageMagic(head: Buffer): boolean {
  return (
    startsWith(head, [0x89, 0x50, 0x4e, 0x47]) ||
    startsWith(head, [0xff, 0xd8, 0xff]) ||
    startsWith(head, ascii('GIF8')) ||
    (startsWith(head, ascii('RIFF')) && startsWith(head, ascii('WEBP'), 8))
  );
}

function isText(head: Buffer): boolean {
  if (head.includes(0)) return false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // The head may end mid-character: allow trimming up to 3 trailing bytes.
  for (let cut = 0; cut <= 3 && cut <= head.length; cut++) {
    try {
      decoder.decode(head.subarray(0, head.length - cut));
      return true;
    } catch {
      /* try a shorter head */
    }
  }
  return false;
}

/** What a file is, from its name and first bytes; null when it is none of image, PDF or text. */
export function fileKind(name: string, head: Buffer): FileKind | null {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  if (IMAGE_EXT.has(ext)) return imageMagic(head) ? 'image' : null;
  if (ext === 'pdf') return startsWith(head, ascii('%PDF')) ? 'pdf' : null;
  return isText(head) ? 'text' : null;
}

/** A file name safe to store: base name only, no control chars or leading dots, <= 120 chars. */
export function safeName(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? '';
  let clean = base.replace(/[\u0000-\u001f\u007f]/g, '');
  // Trim and strip leading dots until stable, so ' ..' or '. .' cannot leave '.' or '..'.
  for (let prev = ''; prev !== clean; ) {
    prev = clean;
    clean = clean.trim().replace(/^\.+/, '');
  }
  if (!clean || clean === '.' || clean === '..') return null;
  if (clean.length <= MAX_NAME) return clean;
  const dot = clean.lastIndexOf('.');
  const ext = dot > 0 && clean.length - dot <= 20 ? clean.slice(dot) : '';
  return clean.slice(0, MAX_NAME - ext.length) + ext;
}

/**
 * `a.pdf` -> `a (2).pdf` -> `a (3).pdf` until the name is not in `taken` (does not add it). With
 * `ignoreCase`, `taken` holds lowercased names and a candidate is compared lowercased (case-insensitive
 * disks). The stem is shortened when needed so a numbered name still fits safeName's 120 characters.
 */
export function uniqueName(name: string, taken: Set<string>, opts: { ignoreCase?: boolean } = {}): string {
  const has = (n: string) => taken.has(opts.ignoreCase ? n.toLowerCase() : n);
  if (!has(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) {
    const suffix = ` (${n})${ext}`;
    const candidate = `${stem.slice(0, Math.max(1, MAX_NAME - suffix.length)).trimEnd()}${suffix}`;
    if (!has(candidate)) return candidate;
  }
}
