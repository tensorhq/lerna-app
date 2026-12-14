/**
 * How much of the lesson-plan track the header can show. The header gives the lesson title and the track
 * one shared slot; the title truncates first (down to `TITLE_MIN`), then the track drops the current
 * step's title ('dots'), then all steps but the current one ('current'). The track never shrinks in
 * 'full' or 'dots' (it would slide under the counter), so the choice must leave it its whole width.
 */
export type TrackMode = 'full' | 'dots' | 'current';

export const SLOT_GAP = 14;   // .outline-mid gap between the title and the track
export const TITLE_MIN = 140; // the lesson title never truncates below this before the track gives way

/** Widths measured in the page (OutlineBar renders a hidden copy of the full track to measure). */
export type TrackWidths = {
  /** The whole track with the current step's title. */
  full: number;
  /** The current step's title, with its margin: `full - title` is the dots-only track. */
  stepTitle: number;
};

/**
 * The widest mode whose track fits `space` (the px the title and the track share) next to the lesson
 * title at `min(titleWidth, TITLE_MIN)`. 'current' is the floor: there the track itself may truncate.
 */
export function chooseTrackMode({ space, titleWidth, track }: {
  space: number;
  /** The lesson title's natural (untruncated) width. */
  titleWidth: number;
  track: TrackWidths;
}): TrackMode {
  const room = space - Math.min(titleWidth, TITLE_MIN) - SLOT_GAP;
  if (track.full <= room) return 'full';
  if (track.full - track.stepTitle <= room) return 'dots';
  return 'current';
}

/** One step down, for when the rendered row still overflows (fonts loaded late, rounding). */
export const narrower = (m: TrackMode): TrackMode => (m === 'full' ? 'dots' : 'current');
