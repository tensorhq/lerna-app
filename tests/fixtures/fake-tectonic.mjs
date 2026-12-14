#!/usr/bin/env node
// Fake `tectonic` for compile tests. Walks book.tex's \input chapters, echoes LERNA-SECTION markers
// into book.log (wrapped at 79 columns, as TeX does), and fails at the first `\undefinedmacro`.
// FAKE_TECTONIC_MODE=log-only: write a canned log with a marker and an error, exit 1.
import fs from 'node:fs';

const args = process.argv.slice(2);
fs.writeFileSync('args.json', JSON.stringify(args));
const wrap = (s) => (s.match(/.{1,79}/g) ?? ['']).join('\n');
const log = ['This is XeTeX, fake'];
const fail = (msg) => {
  log.push(`! ${msg}`, 'l.3 $\\undefinedmacro', '');
  fs.writeFileSync('book.log', log.join('\n'));
  process.stderr.write(`error: ${msg}\nerror: halted on potentially-recoverable error as specified\n`);
  process.exit(1);
};

if (process.env.FAKE_TECTONIC_MODE === 'noisy') {
  process.stdout.write('x'.repeat(64 * 1024));
  setTimeout(() => process.exit(0), 2000);
} else if (process.env.FAKE_TECTONIC_MODE === 'log-only') {
  log.push(wrap('LERNA-SECTION 3f2b1c9e-1234-4abc-9def-0123456789ab:6a7b8c9d-1234-4abc-9def-0123456789ab'));
  fail('Undefined control sequence.');
}
else run();

function run() {
const book = fs.readFileSync('book.tex', 'utf8');
for (const m of book.matchAll(/\\input\{([^}]+)\}/g)) {
  const text = fs.readFileSync(m[1] + '.tex', 'utf8');
  for (const line of text.split('\n')) {
    const mk = line.match(/^\\typeout\{(LERNA-SECTION [^}]*)\}/);
    if (mk) log.push(wrap(mk[1]));
    if (line.includes('$\\undefinedmacro')) fail('Undefined control sequence.');
  }
}
fs.writeFileSync('book.log', log.join('\n'));
fs.writeFileSync('book.pdf', '%PDF-1.5 fake');
}
