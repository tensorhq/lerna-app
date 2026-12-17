/** Lesson-file limits; browser-safe (the drop handler checks sizes before reading). */
export const LIMITS = { fileBytes: 20 * 1024 * 1024, lessonBytes: 200 * 1024 * 1024,
  /** A paper PDF (mirrors MAX_PDF_BYTES in lib/paper/fetch.ts, which is server code). */
  paperBytes: 52_428_800,
};

/** "20 MB" for a byte count of whole megabytes, as refusals word it. */
export const mb = (n: number) => `${n / (1024 * 1024)} MB`;
