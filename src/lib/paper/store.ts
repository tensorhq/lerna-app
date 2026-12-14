import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { lernaHome } from '@/lib/paths';
import type { PaperMeta } from '@/lib/types';

const root = () => path.join(lernaHome(), 'papers');

/** ~/.lerna/papers/<paper id>: one copy per paper id, shared by every lesson. */
export const paperDir = (id: string) => path.join(root(), id);
export const pdfPath = (id: string) => path.join(paperDir(id), 'paper.pdf');

export function writePaper(id: string, files: { pdf: Uint8Array; source: string | null; meta: PaperMeta; pages: string[] }): void {
  fs.mkdirSync(root(), { recursive: true });
  const tmp = path.join(root(), `.tmp-${id}-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(tmp);
  try {
    fs.writeFileSync(path.join(tmp, 'paper.pdf'), files.pdf);
    if (files.source !== null) fs.writeFileSync(path.join(tmp, 'source.tex'), files.source);
    fs.writeFileSync(path.join(tmp, 'meta.json'), JSON.stringify(files.meta));
    fs.writeFileSync(path.join(tmp, 'pages.json'), JSON.stringify(files.pages));
    fs.rmSync(paperDir(id), { recursive: true, force: true });
    fs.renameSync(tmp, paperDir(id));
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

export function readPaperText(id: string): { source: string | null; pages: string[] } | null {
  const dir = paperDir(id);
  try {
    const pages = JSON.parse(fs.readFileSync(path.join(dir, 'pages.json'), 'utf8')) as string[];
    const sp = path.join(dir, 'source.tex');
    return { pages, source: fs.existsSync(sp) ? fs.readFileSync(sp, 'utf8') : null };
  } catch {
    return null;
  }
}
