import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compile, findTectonic, parseLog } from '@/lib/export/tectonic';
import { buildBook } from '@/lib/export/book';
import { fixtureBook, fixtureChapters } from '../fixtures/book';

const FAKE = path.resolve(import.meta.dirname, '../fixtures/fake-tectonic.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-tex-'));
const write = (dir: string, files: Record<string, string>) => {
  for (const [f, s] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), s);
  }
};
const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; });

describe('parseLog', () => {
  it('finds the last marker before the first error, unwrapping 79-column lines', () => {
    const long = 'LERNA-SECTION 3f2b1c9e-1234-4abc-9def-0123456789ab:6a7b8c9d-1234-4abc-9def-0123456789ab';
    const log = ['LERNA-SECTION a:1', long.slice(0, 79), long.slice(79), 'text', '! Missing $ inserted.', 'LERNA-SECTION c:3', '! Later.'].join('\n');
    expect(parseLog(log)).toEqual({ section: '3f2b1c9e-1234-4abc-9def-0123456789ab:6a7b8c9d-1234-4abc-9def-0123456789ab', line: 'Missing $ inserted.' });
    expect(parseLog('LERNA-SECTION a:1\nall good')).toEqual({ section: null, line: '' });
  });
});

describe('findTectonic', () => {
  it('prefers LERNA_TECTONIC, then PATH', () => {
    process.env.LERNA_TECTONIC = FAKE;
    expect(findTectonic()).toBe(FAKE);
    delete process.env.LERNA_TECTONIC;
    const dir = tmp();
    fs.copyFileSync(FAKE, path.join(dir, 'tectonic'));
    fs.chmodSync(path.join(dir, 'tectonic'), 0o755);
    process.env.PATH = dir;
    expect(findTectonic()).toBe(path.join(dir, 'tectonic'));
    process.env.PATH = tmp();
    expect(findTectonic()).toBeNull();
  });
});

describe('compile', () => {
  it('maps a failure to the section and error line (fake binary)', async () => {
    const dir = tmp();
    write(dir, { 'book.tex': '' });
    process.env.FAKE_TECTONIC_MODE = 'log-only';
    const r = await compile(dir, FAKE);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.section).toBe('3f2b1c9e-1234-4abc-9def-0123456789ab:6a7b8c9d-1234-4abc-9def-0123456789ab');
    expect(r.line).toBe('Undefined control sequence.');
    expect(r.log).toContain('! Undefined control sequence.');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'))).toEqual(['-X', 'compile', '--keep-logs', '--untrusted', 'book.tex']);
  });

  it('a failed binary with no log reports its stderr', async () => {
    const dir = tmp();
    const r = await compile(dir, path.join(dir, 'missing-tectonic'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.line).toMatch(/missing-tectonic|ENOENT/);
  });

  it('too much output is reported as such, not as a timeout', async () => {
    const dir = tmp();
    process.env.FAKE_TECTONIC_MODE = 'noisy';
    const r = await compile(dir, FAKE, { maxBuffer: 1024 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.line).toBe('Tectonic printed more output than Lerna can hold and was stopped.');
  });

  it('succeeds with the fake binary', async () => {
    const dir = tmp();
    write(dir, buildBook(fixtureBook, fixtureChapters, { linkBase: 'lerna://' }).files);
    const r = await compile(dir, FAKE);
    expect(r).toEqual({ ok: true, pdf: path.join(dir, 'book.pdf') });
  });

  const real = findTectonic();
  it.skipIf(!real)('compiles the fixture book with real Tectonic', async () => {
    const dir = tmp();
    write(dir, buildBook(fixtureBook, fixtureChapters, { linkBase: 'lerna://' }).files);
    const r = await compile(dir, real!);
    if (!r.ok) throw new Error(`${r.section}: ${r.line}\n${r.log.slice(-3000)}`);
    expect(fs.statSync(r.pdf).size).toBeGreaterThan(1000);
  }, 300_000);

  it.skipIf(!real)('real Tectonic: a bad macro maps to its section', async () => {
    const dir = tmp();
    const chapters = [{ ...fixtureChapters[0], sections: [fixtureChapters[0].sections[0], { stepId: 'bad', title: 'Bad', body: 'x $\\undefinedmacro$', margins: {} }] }];
    write(dir, buildBook(fixtureBook, chapters, { linkBase: 'lerna://' }).files);
    const r = await compile(dir, real!);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.section).toBe('lesson-la:bad');
      expect(r.line).toBe('Undefined control sequence.');
    }
  }, 300_000);
});
