import { describe, it, expect } from 'vitest';
import { createLatest } from '@/lib/client/latest';

/** A load whose calls resolve only when the test says so. */
function controlled() {
  const calls: { n: number; resolve: (v: string) => void; reject: (e: unknown) => void }[] = [];
  const load = () => new Promise<string>((resolve, reject) => { calls.push({ n: calls.length + 1, resolve, reject }); });
  return { calls, load };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('createLatest', () => {
  it('returns the response when nothing superseded it', async () => {
    const c = controlled();
    const l = createLatest(c.load);
    const p = l.fetch();
    c.calls[0].resolve('v1');
    expect(await p).toBe('v1');
  });

  it('a fetch invalidated by an optimistic edit loads again instead of returning stale data', async () => {
    const c = controlled();
    const l = createLatest(c.load);
    const p = l.fetch(); // e.g. the refetch after a teacher turn is done
    l.invalidate(); // e.g. a pin collapsed while it was in flight
    c.calls[0].resolve('stale');
    await tick();
    expect(c.calls).toHaveLength(2); // reloaded
    c.calls[1].resolve('fresh');
    expect(await p).toBe('fresh');
  });

  it('an older fetch superseded by a newer one shares the newer result', async () => {
    const c = controlled();
    const l = createLatest(c.load);
    const a = l.fetch();
    const b = l.fetch();
    c.calls[0].resolve('old');
    await tick();
    expect(c.calls).toHaveLength(2); // no extra load: waits for b
    c.calls[1].resolve('new');
    expect(await a).toBe('new');
    expect(await b).toBe('new');
  });

  it('invalidate after the newest fetch: stale waiters get the reload', async () => {
    const c = controlled();
    const l = createLatest(c.load);
    const a = l.fetch();
    const b = l.fetch();
    l.invalidate();
    c.calls[0].resolve('x');
    c.calls[1].resolve('y');
    await tick();
    const n = c.calls.length;
    expect(n).toBeGreaterThanOrEqual(3);
    for (const k of c.calls.slice(2)) k.resolve('z');
    expect(await a).toBe('z');
    expect(await b).toBe('z');
  });

  it('a failure of the newest fetch rejects it and anyone waiting on it', async () => {
    const c = controlled();
    const l = createLatest(c.load);
    const a = l.fetch();
    const b = l.fetch();
    c.calls[0].resolve('old');
    await tick();
    c.calls[1].reject(new Error('boom'));
    await expect(a).rejects.toThrow('boom');
    await expect(b).rejects.toThrow('boom');
  });

  it('newer fetch resolving before the older one: the older caller gets the newer result, no hang', async () => {
    const c = controlled();
    const l = createLatest(c.load);
    const a = l.fetch();
    const b = l.fetch();
    c.calls[1].resolve('new'); // newest settles first, before anyone waits on it
    expect(await b).toBe('new');
    c.calls[0].resolve('old');
    expect(await a).toBe('new');
    expect(c.calls).toHaveLength(2);
  });

  it('newest fetch rejecting before a stale caller arrives: the stale caller rejects, no hang', async () => {
    const c = controlled();
    const l = createLatest(c.load);
    const a = l.fetch();
    const b = l.fetch();
    c.calls[1].reject(new Error('boom'));
    await expect(b).rejects.toThrow('boom');
    c.calls[0].resolve('old');
    await expect(a).rejects.toThrow('boom');
  });

  it('a stale caller waiting on the newest fetch reloads if an edit lands meanwhile', async () => {
    const c = controlled();
    const l = createLatest(c.load);
    const a = l.fetch();
    const b = l.fetch();
    c.calls[0].resolve('old'); // a now waits on b's load
    await tick();
    l.invalidate();
    c.calls[1].resolve('pre-edit');
    await tick();
    expect(c.calls).toHaveLength(3);
    c.calls[2].resolve('post-edit');
    expect(await a).toBe('post-edit');
    expect(await b).toBe('post-edit');
  });
});
