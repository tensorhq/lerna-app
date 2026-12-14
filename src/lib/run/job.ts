import type { RunnerSession } from './session';

/** Thrown inside a job once it is being stopped (or has timed out). */
export class Stopped extends Error {
  constructor() {
    super('Stopped');
    this.name = 'Stopped';
  }
}

/**
 * One run or preinstall in progress on a lesson: why it is ending, the signal that aborts ensure/install, the
 * time budget (a clock that the caller pauses during installs), and `abandoned`, which rejects when the job must
 * stop waiting for anything (Stop's last resort). Every await in a job goes through `guard`.
 */
export class Job {
  readonly ac = new AbortController();
  reason: 'interrupted' | 'timeout' | null = null;
  /** Set while an exec is in flight. */
  session: RunnerSession | null = null;
  readonly abandoned: Promise<never>;
  private reject!: (e: Error) => void;
  private left: number;
  private since: number | null = null;
  private clock?: ReturnType<typeof setTimeout>;
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(budgetMs: number, private onTimeout: () => void) {
    this.left = budgetMs;
    this.abandoned = new Promise<never>((_, reject) => { this.reject = reject; });
    this.abandoned.catch(() => {});
  }

  /** Starts (or continues) the time budget. */
  resume(): void {
    if (this.reason || this.since != null) return;
    this.since = Date.now();
    this.clock = setTimeout(() => this.onTimeout(), Math.max(0, this.left));
  }
  pause(): void {
    if (this.since == null) return;
    clearTimeout(this.clock);
    this.left -= Date.now() - this.since;
    this.since = null;
  }
  guard<T>(p: Promise<T>): Promise<T> {
    return Promise.race([p, this.abandoned]);
  }
  /** Throws Stopped when the job is being ended. */
  check(): void {
    if (this.reason) throw new Stopped();
  }
  later(ms: number, fn: () => void): void {
    this.timers.push(setTimeout(fn, ms));
  }
  giveUp(): void {
    this.reject(new Stopped());
  }
  end(): void {
    this.pause();
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
}
