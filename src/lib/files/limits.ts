/** Lesson-file limits; browser-safe (the drop handler checks sizes before reading). */
export const LIMITS = { fileBytes: 20 * 1024 * 1024, lessonBytes: 200 * 1024 * 1024 };

/** "20 MB" for a byte count of whole megabytes, as refusals word it. */
export const mb = (n: number) => `${n / (1024 * 1024)} MB`;
