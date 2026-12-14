/**
 * Window size and position, kept in `settings.json` in Electron's userData. Electron-free, unit-tested:
 * the main process passes the displays' work areas in.
 */
import fs from 'node:fs';
import path from 'node:path';

export type Rect = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };

export const DEFAULT_SIZE: Size = { width: 1280, height: 860 };
export const MIN_SIZE: Size = { width: 480, height: 360 };

function isRect(v: unknown): v is Rect {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return ['x', 'y', 'width', 'height'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]));
}

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Saved bounds made safe to restore: on the display they overlap most (else centered on the first, the
 * primary), no larger than its work area, at least MIN_SIZE. Missing or garbled state gives the default
 * size with no position (Electron centers it). `workAreas[0]` is the primary display.
 */
export function clampBounds(saved: unknown, workAreas: Rect[]): Rect | Size {
  const primary = workAreas[0] ?? { x: 0, y: 0, ...DEFAULT_SIZE };
  if (!isRect(saved)) return { width: Math.min(DEFAULT_SIZE.width, primary.width), height: Math.min(DEFAULT_SIZE.height, primary.height) };
  const r = { x: Math.round(saved.x), y: Math.round(saved.y), width: Math.round(saved.width), height: Math.round(saved.height) };
  let area = primary;
  let best = 0;
  for (const a of workAreas) {
    const o = overlap(r, a);
    if (o > best) { best = o; area = a; }
  }
  const width = clamp(r.width, Math.min(MIN_SIZE.width, area.width), area.width);
  const height = clamp(r.height, Math.min(MIN_SIZE.height, area.height), area.height);
  if (best === 0) {
    return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
  }
  return { x: clamp(r.x, area.x, area.x + area.width - width), y: clamp(r.y, area.y, area.y + area.height - height), width, height };
}

export function readSettings(file: string): Record<string, unknown> {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/** Merges `patch` into the file (written via a temp file and rename, so a crash never leaves half a file). */
export function writeSettings(file: string, patch: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...readSettings(file), ...patch }, null, 2));
  fs.renameSync(tmp, file);
}
