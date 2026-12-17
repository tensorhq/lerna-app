import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { joinTextItems } from './quote';

// pdf.js loads its worker with a dynamic import that Next's file tracer can't follow, so the packaged app
// would lack it. Importing the worker statically (and handing it over as globalThis.pdfjsWorker) keeps it
// in the standalone output and lets pdf.js run it in-process.
let workerReady: Promise<void> | null = null;
function loadWorker(): Promise<void> {
  return (workerReady ??= import('pdfjs-dist/legacy/build/pdf.worker.mjs').then((w) => {
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = w;
  }));
}

/** Opens a PDF in pdf.js (Node). The caller destroys the returned task. */
export async function openPdf(pdf: Uint8Array) {
  await loadWorker();
  return pdfjs.getDocument({
    data: new Uint8Array(pdf), // pdf.js takes ownership of the buffer it is given
    disableFontFace: true,
    useSystemFonts: false,
    isEvalSupported: false,
    verbosity: 0,
  } as Parameters<typeof pdfjs.getDocument>[0]); // isEvalSupported is accepted but missing from the types
}

/** The text of each page of a PDF, in page order (the rule for pages.json: see joinTextItems). */
export async function extractPages(pdf: Uint8Array): Promise<string[]> {
  const task = await openPdf(pdf);
  const doc = await task.promise;
  try {
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(joinTextItems(content.items.filter((it) => 'str' in it) as { str: string; hasEOL?: boolean }[]));
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
