import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type CompileResult =
  | { ok: true; pdf: string }
  | { ok: false; log: string; section: string | null; line: string };

/** The Tectonic binary: `LERNA_TECTONIC` if it is an executable file, else `tectonic` on PATH. */
export function findTectonic(): string | null {
  const executable = (p: string) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const env = process.env.LERNA_TECTONIC;
  if (env && executable(env)) return env;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, 'tectonic');
    if (executable(p)) return p;
  }
  return null;
}

// TeX wraps log lines at this many characters (max_print_line); Tectonic keeps the default.
const WRAP = 79;
const MARKER = 'LERNA-SECTION ';

/** A log line plus its continuations: a line exactly WRAP long was wrapped onto the next one. */
function logicalLine(lines: string[], i: number): { text: string; next: number } {
  let text = lines[i];
  let j = i;
  while (lines[j].length === WRAP && j + 1 < lines.length) text += lines[++j];
  return { text, next: j + 1 };
}

/** The last `LERNA-SECTION` marker before the first `! ` error line, and that error's text. */
export function parseLog(log: string): { section: string | null; line: string } {
  const lines = log.split(/\r?\n/);
  let section: string | null = null;
  for (let i = 0; i < lines.length;) {
    const { text, next } = logicalLine(lines, i);
    if (text.startsWith('! ')) return { section, line: text.slice(2).trim() };
    if (text.startsWith(MARKER)) section = text.slice(MARKER.length).trim();
    i = next;
  }
  return { section: null, line: '' };
}

const TIMEOUT_MS = 5 * 60_000;

/**
 * Compiles `<dir>/book.tex` with Tectonic (`-X compile --keep-logs --untrusted book.tex`, cwd = dir;
 * no shell, no shell-escape). On failure, `book.log` is read for the failing section and error line.
 */
export function compile(dir: string, bin: string, opts: { timeoutMs?: number; maxBuffer?: number } = {}): Promise<CompileResult> {
  const logFile = path.join(dir, 'book.log');
  fs.rmSync(logFile, { force: true });
  const args = ['-X', 'compile', '--keep-logs', '--untrusted', 'book.tex'];
  return new Promise((resolve) => {
    execFile(bin, args, { cwd: dir, timeout: opts.timeoutMs ?? TIMEOUT_MS, maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const pdf = path.join(dir, 'book.pdf');
      if (!err && fs.existsSync(pdf)) return resolve({ ok: true, pdf });
      const texLog = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
      const out = `${stdout ?? ''}${stderr ?? ''}`;
      const log = texLog || out;
      const { section, line } = parseLog(log);
      if (line) return resolve({ ok: false, log, section, line });
      const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
      const why =
        e?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'Tectonic printed more output than Lerna can hold and was stopped.'
        : e?.killed ? `Tectonic took longer than ${Math.round((opts.timeoutMs ?? TIMEOUT_MS) / 1000)} seconds and was stopped.`
        : e?.code === 'ENOENT' ? `Tectonic wasn't found at ${bin}.`
        : out.split('\n').find((l) => l.startsWith('error: '))?.slice(7).trim()
          || e?.message || 'Tectonic finished without writing a PDF.';
      resolve({ ok: false, log: log || why, section: null, line: why });
    });
  });
}
