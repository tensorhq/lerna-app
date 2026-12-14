/**
 * "Latest wins" loader. Every `fetch()` resolves with a response that nothing superseded: no later
 * fetch and no later `invalidate()` (an optimistic local edit). A caller whose own response went
 * stale awaits the newest fetch's load instead (already settled or not), or loads again if an
 * invalidate came after every fetch. So a caller always gets current data, never hangs, and can
 * act on it (e.g. clear a local stream) safely.
 */
export function createLatest<T>(load: () => Promise<T>) {
  let seq = 0; // bumped by every fetch start and every invalidate
  let lastFetch = 0; // seq of the newest fetch started
  let lastLoad: Promise<T> | null = null; // that fetch's load (kept after it settles)

  /** Await the load started at `target`; return its outcome if still current, else catch up. */
  async function settleFor(target: number, p: Promise<T>): Promise<T> {
    let value: T;
    try {
      value = await p;
    } catch (err) {
      if (seq === target) throw err;
      return stale();
    }
    if (seq === target) return value;
    return stale();
  }

  function stale(): Promise<T> {
    // Newest bump was a fetch: share its load. Otherwise an invalidate came after it: load again.
    if (seq === lastFetch && lastLoad) return settleFor(lastFetch, lastLoad);
    return fetch();
  }

  function fetch(): Promise<T> {
    const my = ++seq;
    lastFetch = my;
    const p = load();
    lastLoad = p;
    p.catch(() => {}); // a superseded load's rejection is handled (or ignored) by settleFor
    return settleFor(my, p);
  }

  return {
    fetch,
    invalidate() { seq++; },
  };
}
