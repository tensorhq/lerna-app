// Generates tiny.pdf, tiny.atom.xml and tiny.eprint.tar.gz next to this file. Plain Node, no dependencies.
// Run: node tests/fixtures/paper/make-fixtures.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const dir = path.dirname(fileURLToPath(import.meta.url));

// ---- tiny.pdf: 2 pages, standard Helvetica, correct xref ----
function pdf(pages) {
  const objs = []; // objs[i] is the body of object i+1
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objs[1] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objs[2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach((lines, i) => {
    const content = 'BT /F1 14 Tf 72 720 Td 18 TL\n' + lines.map((l) => `(${l}) '`).join('\n') + '\nET';
    objs[3 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objs[4 + i * 2] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
  });
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
fs.writeFileSync(path.join(dir, 'tiny.pdf'), pdf([
  ['1 Introduction', 'We replace the softmax with a kernel.'],
  ['Figure 1: The model.'],
]));

// ---- tiny.atom.xml ----
fs.writeFileSync(path.join(dir, 'tiny.atom.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>arXiv Query</title>
  <entry>
    <id>http://arxiv.org/abs/1706.03762v1</id>
    <published>2017-06-12T17:57:34Z</published>
    <title>Tiny Attention Paper</title>
    <summary>We replace the softmax with a kernel.</summary>
    <author><name>Ada Lovelace</name></author>
    <author><name>Alan Turing</name></author>
  </entry>
</feed>
`);

// ---- tiny.eprint.tar.gz: one ustar entry, main.tex ----
function tar(name, text) {
  const data = Buffer.from(text, 'utf8');
  const h = Buffer.alloc(512);
  h.write(name, 0, 'utf8');
  h.write('0000644\0', 100, 'latin1');
  h.write('0000000\0', 108, 'latin1');
  h.write('0000000\0', 116, 'latin1');
  h.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'latin1');
  h.write('00000000000\0', 136, 'latin1');
  h.fill(0x20, 148, 156);
  h.write('0', 156, 'latin1');
  h.write('ustar\0', 257, 'latin1');
  h.write('00', 263, 'latin1');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([h, data, pad, Buffer.alloc(1024)]);
}
fs.writeFileSync(path.join(dir, 'tiny.eprint.tar.gz'), gzipSync(tar('main.tex',
  '\\documentclass{article}\n\\begin{document}\n\\section{Introduction}\nWe replace the softmax with a kernel.\n\\end{document}\n')));
