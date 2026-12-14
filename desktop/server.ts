/**
 * Runs the Next standalone server (`.next/standalone/server.js`) as a child of the Electron main process.
 * Electron-free on purpose, so it can be unit-tested under plain Node (execPath = node).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';

export const HOST = '127.0.0.1';

/** Asks the OS for a free TCP port on 127.0.0.1 (listen on port 0, read it back, close). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, HOST, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('no port'))));
    });
  });
}

/**
 * The server's environment. ELECTRON_RUN_AS_NODE makes the Electron binary behave as plain Node;
 * HOSTNAME/PORT are read by Next's standalone server.js; LERNA_DESKTOP marks the desktop build.
 * Everything else (LERNA_HOME, PATH, HOME) passes through from the parent.
 */
export function serverEnv(base: NodeJS.ProcessEnv, port: number): NodeJS.ProcessEnv {
  return { ...base, ELECTRON_RUN_AS_NODE: '1', HOSTNAME: HOST, PORT: String(port), LERNA_DESKTOP: '1', NODE_ENV: 'production' };
}

export type StartOpts = {
  /** Absolute path of the standalone server.js. */
  serverJs: string;
  /** The runtime to launch it with: Electron's own binary (process.execPath) in the app. */
  execPath: string;
  env?: NodeJS.ProcessEnv;
  readyTimeoutMs?: number;
  log?: (line: string) => void;
};

export type RunningServer = { port: number; url: string; stop(): Promise<void> };

class EarlyExit extends Error {}

/**
 * Starts the server on a free port and resolves once it answers HTTP. Another process can grab the port
 * between freePort() and the server's bind; if the server exits early, it is tried once more on a new port.
 */
export async function startServer(o: StartOpts): Promise<RunningServer> {
  try {
    return await startOnce(o);
  } catch (e) {
    if (!(e instanceof EarlyExit)) throw e;
    (o.log ?? (() => {}))(`${e.message}; retrying on another port\n`);
    return startOnce(o);
  }
}

async function startOnce(o: StartOpts): Promise<RunningServer> {
  const port = await freePort();
  const url = `http://${HOST}:${port}`;
  // stdin is a pipe that is never written: if Electron dies (even SIGKILL), the pipe closes and the server
  // sees EOF and exits (src/instrumentation.ts), releasing ~/.lerna/server.lock and killing its claude runs.
  const child = spawn(o.execPath, [o.serverJs], {
    env: serverEnv(o.env ?? process.env, port),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin?.on('error', () => {});
  const log = o.log ?? (() => {});
  child.stdout?.on('data', (b: Buffer) => log(b.toString()));
  child.stderr?.on('data', (b: Buffer) => log(b.toString()));

  let exited = false;
  const exitP = new Promise<void>((resolve) => child.once('exit', () => { exited = true; resolve(); }));

  try {
    await waitForHttp(url, child, () => exited, o.readyTimeoutMs ?? 30_000);
  } catch (e) {
    await kill(child, exitP, () => exited);
    throw e;
  }
  return { port, url, stop: () => kill(child, exitP, () => exited) };
}

async function waitForHttp(url: string, child: ChildProcess, hasExited: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasExited()) throw new EarlyExit(`server exited early (code ${child.exitCode})`);
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) });
      return; // any HTTP answer means it's listening
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not answer within ${timeoutMs} ms`);
}

/** SIGTERM, then SIGKILL if it hasn't exited after 5 s. */
async function kill(child: ChildProcess, exitP: Promise<void>, hasExited: () => boolean) {
  if (hasExited()) return;
  child.kill('SIGTERM');
  const timer = setTimeout(() => { if (!hasExited()) child.kill('SIGKILL'); }, 5000);
  await exitP;
  clearTimeout(timer);
}
