import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { onShutdown } from '@/lib/shutdown';

type Ev = Record<string, unknown>;
const TERMINAL = new Set(['done', 'missing', 'syntax', 'ok', 'prelude', 'pong', 'exit']);

// Live runner children of this process (on globalThis: dev HMR may load this module twice). Killed on shutdown.
const g = globalThis as unknown as { __lernaRunnerChildren?: Set<ChildProcessWithoutNullStreams> };
const liveChildren = (g.__lernaRunnerChildren ??= new Set());

interface Pending { push(ev: Ev): void; fail(): void }

/** Last ~2 KB of stderr with blank lines collapsed (the SSH helper prints a newline heartbeat every second). */
function tail(s: string): string {
  return s.split('\n').filter((l) => l.trim()).join('\n').slice(-2048);
}

/** Client for one runner process: JSON lines over stdin/stdout, one pending request per id. */
export class RunnerSession {
  lastUsed = Date.now();
  busy = false;
  private pending = new Map<string, Pending>();
  private exited: { code: number | null; stderr: string } | null = null;
  private stderr = '';
  private nextId = 1;
  private readyEv: Ev | null = null;
  private readyWaiters: { resolve(e: Ev): void; reject(e: Error): void }[] = [];

  constructor(private child: ChildProcessWithoutNullStreams) {
    liveChildren.add(child);
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        this.onLine(line);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => { this.stderr = (this.stderr + d).slice(-8192); });
    child.stdin.on('error', () => { /* EPIPE: the exit handler reports it */ });
    let finished = false;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      liveChildren.delete(child);
      this.exited = { code, stderr: tail(this.stderr) };
      for (const w of this.readyWaiters.splice(0)) {
        w.reject(new Error(`runner exited before ready (code ${code})${this.exited.stderr ? `: ${this.exited.stderr}` : ''}`));
      }
      for (const p of [...this.pending.values()]) p.fail();
    };
    // 'close' (not 'exit'): fires after stdout/stderr drained, so a final `done` line is never lost to a synthetic exit.
    child.on('close', (code) => finish(code));
    child.on('error', () => finish(null));
  }

  get alive(): boolean { return !this.exited; }
  /** True while any request (not only exec) awaits its terminal event, even if its consumer walked away. */
  get inFlight(): boolean { return this.busy || this.pending.size > 0; }

  private onLine(line: string) {
    if (!line.trim()) return;
    let ev: Ev;
    try { ev = JSON.parse(line); } catch { return; }
    if (!ev || typeof ev !== 'object' || typeof ev.ev !== 'string') return;
    if (ev.ev === 'ready') {
      this.readyEv = ev;
      for (const w of this.readyWaiters.splice(0)) w.resolve(ev);
      return;
    }
    if (typeof ev.id === 'string') this.pending.get(ev.id)?.push(ev);
  }

  ready(): Promise<{ python: string }> {
    const ok = (e: Ev) => ({ python: String(e.python ?? '') });
    if (this.readyEv) return Promise.resolve(ok(this.readyEv));
    if (this.exited) return Promise.reject(new Error(`runner exited before ready (code ${this.exited.code})${this.exited.stderr ? `: ${this.exited.stderr}` : ''}`));
    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve: (e) => resolve(ok(e)), reject }));
  }

  /** Sends one op and yields its events through the terminal one. The op is written immediately, not on first iteration. */
  request(op: Record<string, unknown>): AsyncIterable<Ev> {
    const id = typeof op.id === 'string' ? op.id : `r${this.nextId++}`;
    const isExec = op.op === 'exec';
    const queue: Ev[] = [];
    let wake: (() => void) | null = null;
    let ended = false;
    let abandoned = false;
    const end = () => {
      if (ended) return;
      ended = true;
      this.pending.delete(id);
      if (isExec) this.busy = false;
      this.lastUsed = Date.now();
    };
    const notify = () => { const w = wake; wake = null; w?.(); };
    const push = (ev: Ev) => { if (!abandoned) queue.push(ev); if (TERMINAL.has(String(ev.ev))) end(); notify(); };

    this.lastUsed = Date.now();
    if (isExec) this.busy = true;
    if (this.exited) {
      push({ ev: 'exit', code: this.exited.code, stderr: this.exited.stderr });
    } else {
      this.pending.set(id, {
        push,
        fail: () => push({ ev: 'exit', code: this.exited!.code, stderr: this.exited!.stderr }),
      });
      try { this.child.stdin.write(JSON.stringify({ ...op, id }) + '\n'); } catch { /* exit handler follows */ }
    }
    return {
      async *[Symbol.asyncIterator]() {
        try {
          for (;;) {
            const ev = queue.shift();
            if (ev) {
              yield ev;
              if (TERMINAL.has(String(ev.ev))) return;
              continue;
            }
            await new Promise<void>((r) => { wake = r; });
          }
        } finally {
          // Consumer left early: drop its queue but stay pending/busy until the terminal event or process exit.
          abandoned = true; queue.length = 0;
        }
      },
    };
  }

  interrupt(): void {
    if (this.exited) return;
    try { this.child.stdin.write('{"op":"interrupt"}\n'); } catch { /* ignore */ }
  }

  /** SIGTERM now; SIGKILL after 3 s if it is still around. */
  kill(): void {
    if (this.exited) return;
    try { this.child.kill('SIGTERM'); } catch { /* gone */ }
    const t = setTimeout(() => { if (!this.exited) { try { this.child.kill('SIGKILL'); } catch { /* gone */ } } }, 3000);
    t.unref();
  }
}

function killAllChildren() {
  for (const c of liveChildren) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
}
const gs = globalThis as unknown as { __lernaRunnerShutdown?: boolean };
if (!gs.__lernaRunnerShutdown) { gs.__lernaRunnerShutdown = true; onShutdown(killAllChildren); }

/**
 * Caps live sessions at `max`, closes sessions idle for `idleMs`. Past `max`, `get` evicts the least recently used
 * idle session; if all are busy it polls every 50 ms until one goes idle (never kills a busy one).
 */
export function createSessionPool(o: { max: number; idleMs: number; start: (lessonId: string) => Promise<RunnerSession> }) {
  const live = new Map<string, RunnerSession>();
  const starting = new Map<string, Promise<RunnerSession>>();
  const isIdle = (s: RunnerSession) => !s.inFlight;

  const prune = () => { for (const [k, s] of live) if (!s.alive) live.delete(k); };

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, s] of live) {
      if (!s.alive) live.delete(k);
      else if (isIdle(s) && now - s.lastUsed >= o.idleMs) { live.delete(k); s.kill(); }
    }
  }, Math.max(10, Math.min(30_000, Math.floor(o.idleMs / 2))));
  timer.unref();

  async function makeRoom(self: string): Promise<void> {
    for (;;) {
      prune();
      const others = starting.size - (starting.has(self) ? 1 : 0);
      if (live.size + others < o.max) return;
      let lru: [string, RunnerSession] | null = null;
      for (const e of live) if (isIdle(e[1]) && (!lru || e[1].lastUsed < lru[1].lastUsed)) lru = e;
      if (lru) { live.delete(lru[0]); lru[1].kill(); return; }
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  const pool = {
    async get(lessonId: string): Promise<RunnerSession> {
      const have = pool.peek(lessonId);
      if (have) { have.lastUsed = Date.now(); return have; }
      const inflight = starting.get(lessonId);
      if (inflight) return inflight;
      const p = (async () => {
        await makeRoom(lessonId);
        const s = await o.start(lessonId);
        live.set(lessonId, s);
        return s;
      })();
      starting.set(lessonId, p);
      try { return await p; } finally { starting.delete(lessonId); }
    },
    peek(lessonId: string): RunnerSession | null {
      const s = live.get(lessonId);
      if (s && !s.alive) { live.delete(lessonId); return null; }
      return s ?? null;
    },
    close(lessonId: string): void {
      const s = live.get(lessonId);
      live.delete(lessonId);
      s?.kill();
    },
    closeAll(): void {
      for (const s of live.values()) s.kill();
      live.clear();
    },
  };
  onShutdown(() => pool.closeAll());
  return pool;
}
