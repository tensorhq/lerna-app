// Copies the pdf.js worker into public/ so the browser can load it from the same origin.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = path.join(root, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs');
const to = path.join(root, 'public', 'pdf.worker.min.mjs');
if (!fs.existsSync(from)) {
  console.warn('copy-pdf-worker: pdfjs-dist is not installed; skipping');
} else {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
