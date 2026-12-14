// Smoke test for the packaged app (after `npm run desktop:build`):
//   node desktop/smoke.mjs [path/to/Lerna.app]
// Launches the app binary inside the built .app with a temp LERNA_HOME and userData (never ~/.lerna),
// reads the server's port from its stdout, waits for /api/health, checks the page and the export route
// load, waits for the (hidden) window to render, then quits it and checks the server let go of the lock.
// Exits 0 on success.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appPath = path.resolve(process.argv[2] ?? path.join(root, 'desktop/release', `mac-${process.arch}`, 'Lerna.app'));
const bin = path.join(appPath, 'Contents/MacOS/Lerna');
if (!fs.existsSync(bin)) {
  console.error(`no packaged app at ${appPath}: run \`npm run desktop:build\` first`);
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-smoke-'));
const home = path.join(tmp, 'home');
const shots = path.join(tmp, 'shots');
const log = (s) => console.log(`[smoke] ${s}`);
log(`app ${appPath}`);
log(`LERNA_HOME ${home}`);

// A local stand-in for arXiv serving the Task 4 fixtures (the Atom feed's id is rewritten to PAPER_ID).
const PAPER_ID = '2401.00001';
const fx = path.join(root, 'tests/fixtures/paper');
const arxiv = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/api/query') {
    const atom = fs.readFileSync(path.join(fx, 'tiny.atom.xml'), 'utf8').replaceAll('1706.03762', PAPER_ID);
    res.writeHead(200, { 'content-type': 'application/atom+xml' }).end(atom);
  } else if (pathname.startsWith('/pdf/')) {
    res.writeHead(200, { 'content-type': 'application/pdf' }).end(fs.readFileSync(path.join(fx, 'tiny.pdf')));
  } else if (pathname.startsWith('/e-print/')) {
    res.writeHead(200, { 'content-type': 'application/gzip' }).end(fs.readFileSync(path.join(fx, 'tiny.eprint.tar.gz')));
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((r) => arxiv.listen(0, '127.0.0.1', r));
const arxivBase = `http://127.0.0.1:${arxiv.address().port}`;
log(`fake arXiv ${arxivBase}`);

const env = { ...process.env, LERNA_HOME: home, LERNA_USER_DATA: path.join(tmp, 'userData'), LERNA_PRINT_PORT: '1', LERNA_CAPTURE: shots, LERNA_ARXIV_BASE: arxivBase };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(bin, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
let exited = false;
const exitP = new Promise((r) => child.once('exit', (code, sig) => { exited = true; r({ code, sig }); }));
const portP = new Promise((resolve) => {
  const onData = (b) => {
    output += b.toString();
    const m = /^LERNA_PORT=(\d+)$/m.exec(output);
    if (m) resolve(Number(m[1]));
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', (b) => { output += b.toString(); });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function within(ms, what, fn, { whileRunning = true } = {}) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (whileRunning && exited) throw new Error(`the app exited while waiting for ${what}`);
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(250);
  }
}

let failed = null;
try {
  const port = await Promise.race([portP, sleep(60_000).then(() => { throw new Error('no LERNA_PORT line within 60 s'); }), exitP.then(() => { throw new Error('the app exited before printing its port'); })]);
  const base = `http://127.0.0.1:${port}`;
  log(`server port ${port}`);

  const health = await within(60_000, '/api/health', async () => {
    const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(30_000) });
    return r.status === 200 ? r.json() : null;
  });
  log(`/api/health: ok=${health.ok} locked=${health.locked} version=${health.version ?? '-'} loggedIn=${health.loggedIn}`);
  if (health.locked || health.lockError) throw new Error(`the temp home is locked or unwritable: ${JSON.stringify(health)}`);

  const page = await fetch(`${base}/`);
  if (page.status !== 200) throw new Error(`GET / answered ${page.status}`);
  log('GET / 200');

  // The export route (whose trace excludes src/ and docs/) loads and answers for an unknown book.
  const exp = await fetch(`${base}/api/books/no-such-book/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  if (exp.status !== 404) throw new Error(`POST /api/books/no-such-book/export answered ${exp.status}`);
  log('export route 404 for an unknown book');

  // Paper download (pdf.js text extraction inside the packaged server), PDF serving, and the pdf.js worker.
  const jsonHeaders = { 'content-type': 'application/json', origin: base };
  const pr = await fetch(`${base}/api/papers`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ ref: PAPER_ID }) });
  const pj = await pr.json().catch(() => null);
  if (pr.status !== 200 || pj?.pages !== 2) throw new Error(`POST /api/papers answered ${pr.status} ${JSON.stringify(pj)} (want 200 with pages 2)`);
  log(`POST /api/papers 200 (${pj.id ?? PAPER_ID}, ${pj.pages} pages)`);
  const pdfRes = await fetch(`${base}/api/papers/${PAPER_ID}v1/pdf`);
  const pdfHead = Buffer.from(await pdfRes.arrayBuffer()).subarray(0, 4).toString('latin1');
  if (pdfRes.status !== 200 || pdfHead !== '%PDF') throw new Error(`GET /api/papers/${PAPER_ID}v1/pdf answered ${pdfRes.status} starting ${JSON.stringify(pdfHead)}`);
  log('paper PDF served (%PDF)');
  const worker = await fetch(`${base}/pdf.worker.min.mjs`);
  const wtype = worker.headers.get('content-type') ?? '';
  await worker.arrayBuffer();
  if (worker.status !== 200 || !/javascript/i.test(wtype)) throw new Error(`GET /pdf.worker.min.mjs answered ${worker.status} ${wtype}`);
  log(`pdf.js worker 200 (${wtype})`);

  // The server got the bundled Tectonic (LERNA_TECTONIC), not whatever is on PATH.
  const tectonic = path.join(appPath, 'Contents/Resources/tectonic/tectonic');
  if (!output.includes(`[desktop] tectonic: ${tectonic}`)) throw new Error(`the server was not given the bundled Tectonic (${tectonic})`);
  log(`LERNA_TECTONIC ${tectonic}`);

  if (!fs.existsSync(path.join(home, 'server.lock'))) throw new Error('the server did not take the lock in the temp home');

  const png = await within(30_000, 'the window to render', async () => fs.readdirSync(shots).find((f) => f.endsWith('.png')) ?? null);
  log(`window rendered: ${path.join(shots, png)}`);
} catch (e) {
  failed = e;
} finally {
  if (!exited) child.kill('SIGTERM'); // the app's quit path: stops the server first
  const t = setTimeout(() => { if (!exited) child.kill('SIGKILL'); }, 15_000);
  const { code, sig } = await exitP;
  clearTimeout(t);
  log(`app exited (code ${code}, signal ${sig})`);
  arxiv.close();
}

if (!failed) {
  // The server is gone once its lock is released.
  try {
    await within(10_000, 'the server to release the lock', async () => !fs.existsSync(path.join(home, 'server.lock')), { whileRunning: false });
    log('lock released');
  } catch (e) {
    failed = e;
  }
}

if (failed) {
  console.error(`[smoke] FAILED: ${failed.message}\n--- app output ---\n${output.slice(-4000)}`);
  process.exit(1);
}
fs.rmSync(tmp, { recursive: true, force: true });
log('PASS');
process.exit(0);
