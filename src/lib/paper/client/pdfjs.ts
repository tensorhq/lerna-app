type PdfjsModule = typeof import('pdfjs-dist');
let mod: Promise<PdfjsModule> | null = null;

/** pdf.js, imported on first use in the browser (never at module load, so SSR never touches it). */
export function pdfjs(): Promise<PdfjsModule> {
  mod ??= import('pdfjs-dist').then((m) => {
    m.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
    return m;
  });
  return mod;
}
