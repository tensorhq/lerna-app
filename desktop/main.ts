/**
 * Electron main process. Starts the Next standalone server inside Electron's own Node (a child with
 * ELECTRON_RUN_AS_NODE=1) on 127.0.0.1:<free port> and opens one window on it. Shell features: one
 * instance, `lerna://lesson/<id>?step=<stepId>` links, remembered window bounds, a standard menu, and a
 * quit that stops the server (which kills its `claude` children and releases ~/.lerna/server.lock).
 * Bundled by desktop/build.mjs to desktop/dist/main.mjs.
 *
 * Environment (all optional):
 *   LERNA_HOME        data folder (default ~/.lerna), passed through to the server
 *   LERNA_USER_DATA   Electron userData (settings.json, single-instance lock); the smoke test isolates it
 *   LERNA_SERVER_JS   the standalone server.js (default: in the app's Resources, or ../../.next/standalone)
 *   LERNA_TECTONIC    the Tectonic binary (default: the bundled one, if present)
 *   LERNA_PRINT_PORT  =1: print `LERNA_PORT=<port>` on stdout once the server answers (desktop/smoke.mjs)
 *   LERNA_CAPTURE     a folder: keep the window hidden and save a PNG after each page settles (manual checks)
 */
import { app, BrowserWindow, Menu, screen, shell, type MenuItemConstructorOptions } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer as startChild, type RunningServer } from './server';
import { findLinkInArgv, lessonPath, parseLessonLink } from './links';
import { clampBounds, readSettings, writeSettings, type Rect } from './windowState';

const here = path.dirname(fileURLToPath(import.meta.url)); // desktop/dist, or Resources/app in the package

app.setName('Lerna');
if (process.env.LERNA_USER_DATA) app.setPath('userData', path.resolve(process.env.LERNA_USER_DATA));

const SERVER_JS =
  process.env.LERNA_SERVER_JS ??
  (app.isPackaged ? path.join(process.resourcesPath, 'standalone', 'server.js') : path.resolve(here, '../../.next/standalone/server.js'));

/** The bundled Tectonic (electron-builder extraResources), or desktop/vendor's in `desktop:dev`. */
function bundledTectonic(): string | null {
  const p = app.isPackaged
    ? path.join(process.resourcesPath, 'tectonic', 'tectonic')
    : path.resolve(here, '../vendor/tectonic', `darwin-${process.arch}`, 'tectonic');
  return fs.existsSync(p) ? p : null;
}

/** The brief's interface: the standalone server on 127.0.0.1, a free port, HOSTNAME/PORT/LERNA_DESKTOP set. */
export function startServer(): Promise<RunningServer> {
  const tectonic = process.env.LERNA_TECTONIC ?? bundledTectonic();
  console.log(`[desktop] tectonic: ${tectonic ?? 'tectonic on PATH'}`);
  return startChild({
    serverJs: SERVER_JS,
    execPath: process.execPath,
    env: { ...process.env, ...(tectonic ? { LERNA_TECTONIC: tectonic } : {}) },
    log: (s) => process.stdout.write(`[server] ${s}`),
  });
}

let server: RunningServer | null = null;
let win: BrowserWindow | null = null;
let quitting = false;
/** A link that arrived before the window was ready (macOS launches the app to open it). */
let pendingLink: string | null = null;
const captureDir = process.env.LERNA_CAPTURE ? path.resolve(process.env.LERNA_CAPTURE) : null;

// ---------- single instance and links ----------

if (!app.requestSingleInstanceLock()) {
  // Another Lerna is running: it gets our argv (and any link) through 'second-instance'.
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const link = findLinkInArgv(argv);
    if (link) void openLink(link);
    else focusWindow();
  });
  // Registered before 'ready': a link that launches the app arrives early.
  app.on('open-url', (e, url) => {
    e.preventDefault();
    void openLink(url);
  });
  if (app.isPackaged) app.setAsDefaultProtocolClient('lerna');
  pendingLink = findLinkInArgv(process.argv);
  main().catch((err) => {
    console.error('[desktop] failed to start:', err);
    void server?.stop();
    app.exit(1);
  });
}

function focusWindow() {
  if (!win || win.isDestroyed()) {
    if (server && !quitting) createWindow(server.url);
    return;
  }
  if (win.isMinimized()) win.restore();
  if (!captureDir) win.show();
  win.focus();
}

/** Opens a lerna:// link: the lesson at that step, or the home page with a notice if the lesson is gone. */
async function openLink(url: string) {
  const link = parseLessonLink(url);
  if (!link) {
    console.warn(`[desktop] ignored link: ${url.slice(0, 200)}`);
    focusWindow();
    return;
  }
  if (!server || !win || win.isDestroyed()) {
    pendingLink = url;
    if (server && !quitting) createWindow(server.url);
    return;
  }
  let target = lessonPath(link);
  try {
    const r = await fetch(`${server.url}/api/lessons/${link.id}`, { signal: AbortSignal.timeout(5000) });
    if (r.status === 404) target = '/?notice=missing-lesson';
  } catch { /* let the page report it */ }
  focusWindow();
  if (win) load(win, `${server.url}${target}`);
}

/** loadURL rejects when a page navigates away mid-load (ERR_ABORTED); that's not an error here. */
function load(w: BrowserWindow, url: string) {
  w.loadURL(url).catch((e) => { if (!String(e).includes('ERR_ABORTED')) console.warn('[desktop] load failed:', url, e); });
}

// ---------- window ----------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function workAreas(): Rect[] {
  const primary = screen.getPrimaryDisplay();
  return [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea);
}

function createWindow(url: string) {
  const bounds = clampBounds(readSettings(settingsFile()).windowBounds, workAreas());
  const w = new BrowserWindow({
    ...bounds,
    minWidth: 480,
    minHeight: 360,
    title: 'Lerna',
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win = w;

  let saveTimer: NodeJS.Timeout | undefined;
  const save = () => {
    if (w.isDestroyed() || w.isFullScreen() || w.isMinimized()) return;
    try { writeSettings(settingsFile(), { windowBounds: w.getNormalBounds() }); } catch (e) { console.warn('[desktop] settings.json:', e); }
  };
  const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 500); };
  w.on('resize', saveSoon);
  w.on('move', saveSoon);
  w.on('close', () => { clearTimeout(saveTimer); save(); });
  w.on('closed', () => { if (win === w) win = null; });

  // Links to other sites open in the browser; the window only ever shows the local server.
  const isApp = (u: string) => u.startsWith(`${url}/`) || u === url;
  w.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:/i.test(u) && !isApp(u)) void shell.openExternal(u);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, u) => {
    if (isApp(u)) return;
    e.preventDefault();
    if (/^https?:/i.test(u)) void shell.openExternal(u);
  });

  w.once('ready-to-show', () => { if (!captureDir) w.show(); });
  if (captureDir) captureEachPage(w, captureDir);

  const first = pendingLink;
  pendingLink = null;
  if (first && parseLessonLink(first)) void openLink(first);
  else load(w, url);
}

/** Manual checks (LERNA_CAPTURE): a PNG of each page once it has settled, named in order. */
function captureEachPage(w: BrowserWindow, dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  let timer: NodeJS.Timeout | undefined;
  const shoot = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (w.isDestroyed()) return;
      const u = new URL(w.webContents.getURL());
      const name = `${String(++n).padStart(2, '0')}${(u.pathname + u.search).replace(/[^A-Za-z0-9]+/g, '_')}.png`;
      fs.writeFileSync(path.join(dir, name), (await w.webContents.capturePage()).toPNG());
      console.log(`[desktop] captured ${path.join(dir, name)} (${u.pathname}${u.search})`);
    }, 3000);
  };
  w.webContents.on('did-stop-loading', shoot);
  w.webContents.on('did-navigate-in-page', shoot);
}

// ---------- menu ----------

function find(action: 'open' | 'next' | 'prev') {
  void win?.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('lerna:find', { detail: ${JSON.stringify(action)} }))`).catch(() => {});
}

function buildMenu() {
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        { label: 'All Lessons', accelerator: 'CmdOrCtrl+Shift+H', click: () => { focusWindow(); if (server && win) load(win, `${server.url}/`); } },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
        { type: 'separator' },
        // The page draws its own find bar (src/components/FindBar.tsx); there is no preload, so it is told by event.
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => find('open') },
        { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => find('next') },
        { label: 'Find Previous', accelerator: 'Shift+CmdOrCtrl+G', click: () => find('prev') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Back', accelerator: 'CmdOrCtrl+[', click: () => win?.webContents.navigationHistory.goBack() },
        { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: () => win?.webContents.navigationHistory.goForward() },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: 'Claude Code Setup…', click: () => { focusWindow(); if (server && win) load(win, `${server.url}/setup`); } }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- lifecycle ----------

async function main() {
  await app.whenReady();
  buildMenu();
  server = await startServer();
  console.log(`[desktop] server on ${server.url}`);
  if (process.env.LERNA_PRINT_PORT === '1') console.log(`LERNA_PORT=${server.port}`);
  if (quitting) return;
  createWindow(server.url);
}

// macOS: closing the window leaves the app (and any running lesson turn) going; the Dock icon reopens it.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => focusWindow());

// Stop the server before exiting: hold the quit until the child is gone (it kills its claude children).
app.on('before-quit', (e) => {
  if (quitting && !server) return;
  if (!server) { quitting = true; return; }
  e.preventDefault();
  if (quitting) return;
  quitting = true;
  const s = server;
  // Closing the windows fires pagehide, so each page's keepalive position save reaches the server before it stops.
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  for (const w of wins) w.close();
  const flushed = wins.length ? new Promise<void>((r) => setTimeout(r, 300)) : Promise.resolve();
  flushed.then(() => s.stop()).finally(() => { server = null; app.quit(); });
});

// Ctrl-C in `npm run desktop:dev` (or a kill) goes through the same quit path, so the server stops too.
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => app.quit());
