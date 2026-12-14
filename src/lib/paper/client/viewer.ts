// Pure layout helpers for the PDF viewer (no DOM, no pdf.js).

export const ZOOMS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3];

/** The scale at which a page `pageWidth` wide fills `containerWidth` less padding. */
export function fitScale(containerWidth: number, pageWidth: number, pad = 32): number {
  return Math.max(0.1, (containerWidth - pad) / pageWidth);
}

/** The next stop on ZOOMS above (dir 1) or below (dir -1) `scale`; stays at the ends. */
export function stepZoom(scale: number, dir: 1 | -1): number {
  const eps = 1e-6;
  if (dir === 1) return ZOOMS.find((z) => z > scale + eps) ?? ZOOMS[ZOOMS.length - 1];
  return [...ZOOMS].reverse().find((z) => z < scale - eps) ?? ZOOMS[0];
}

/** How many pages either side of the view keep a canvas: fewer as each canvas grows (`pagePixels` = width x height in device pixels). */
export function keepRadius(pagePixels: number, budget = 160_000_000): number {
  if (!(pagePixels > 0)) return 6;
  return Math.max(1, Math.min(6, Math.floor(budget / (4 * pagePixels) / 2)));
}

/** Pages (1-based) that keep a rendered canvas: those within `radius` of a visible page. */
export function keepCanvases(visible: number[], total: number, radius = 6): Set<number> {
  const keep = new Set<number>();
  for (const v of visible) {
    for (let p = Math.max(1, v - radius); p <= Math.min(total, v + radius); p++) keep.add(p);
  }
  return keep;
}

/** Which page (1-based) the scroll position is in, and how far down it (0..1). */
export function positionOf(pageTops: number[], pageHeights: number[], scrollTop: number): { page: number; offset: number } {
  if (!pageTops.length) return { page: 1, offset: 0 };
  let i = 0;
  while (i + 1 < pageTops.length && pageTops[i + 1] <= scrollTop) i++;
  const h = pageHeights[i] || 1;
  return { page: i + 1, offset: Math.min(1, Math.max(0, (scrollTop - pageTops[i]) / h)) };
}

/** The scrollTop that puts `pos` at the top. Inverse of positionOf. */
export function scrollFor(pageTops: number[], pageHeights: number[], pos: { page: number; offset: number }): number {
  const i = Math.min(pageTops.length, Math.max(1, pos.page)) - 1;
  if (i < 0) return 0;
  return pageTops[i] + Math.min(1, Math.max(0, pos.offset)) * pageHeights[i];
}

/** Whether two scales are the same to the precision the viewer lays out at. */
export const sameScale = (a: number, b: number): boolean => Math.round(a * 1000) === Math.round(b * 1000);
