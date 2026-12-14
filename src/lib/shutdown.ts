/**
 * Process-exit cleanup for the server: releasing ~/.lerna/server.lock and killing running `claude` children.
 * State lives on globalThis because Next bundles proxy, instrumentation and routes separately (and dev HMR
 * re-evaluates modules): the process-level handlers must be installed once and see every registered task.
 */
type Task = () => void;
const g = globalThis as unknown as { __lernaShutdown?: { tasks: Set<Task>; installed: boolean } };
const state = (g.__lernaShutdown ??= { tasks: new Set(), installed: false });

const SIGNALS = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 } as const;

function runAll() {
  for (const t of [...state.tasks]) {
    state.tasks.delete(t);
    try { t(); } catch { /* best effort while exiting */ }
  }
}

/** Runs `task` (synchronously) on process exit, SIGINT, SIGTERM or SIGHUP. Returns an unregister function. */
export function onShutdown(task: Task): () => void {
  state.tasks.add(task);
  if (!state.installed) {
    state.installed = true;
    process.on('exit', runAll);
    for (const [sig, n] of Object.entries(SIGNALS) as [NodeJS.Signals, number][]) {
      const handler = () => {
        runAll();
        // Listening to a signal cancels Node's default (exit). If nobody else (Next's own server) will
        // exit on it, do it ourselves with the conventional code.
        if (process.listenerCount(sig) <= 1) process.exit(128 + n);
      };
      process.on(sig, handler);
    }
  }
  return () => { state.tasks.delete(task); };
}

/**
 * The desktop server is a child of Electron with a stdin pipe. When Electron goes away (quit or crash),
 * the pipe closes and stdin ends: exit, which runs the shutdown tasks (lock released, claude children killed).
 */
export function exitWhenOrphaned(stdin: NodeJS.ReadableStream = process.stdin, exit: (code: number) => void = (c) => process.exit(c)): void {
  let done = false;
  const gone = () => { if (!done) { done = true; exit(0); } };
  stdin.on('end', gone);
  stdin.on('close', gone);
  stdin.on('error', gone);
  stdin.on('data', () => {}); // drain; nothing is ever sent
  stdin.resume();
}
