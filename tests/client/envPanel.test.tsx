// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EnvPanel } from '@/components/EnvPanel';
import { proxyVerdict } from './proxyGuard';
import type { EnvInfo } from '@/lib/run/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const env = (o: Partial<EnvInfo> = {}): EnvInfo => ({
  dir: '~/.lerna/lessons/L1', cwd: '~/.lerna/lessons/L1', kind: 'managed', machine: 'local', preparing: [],
  packages: [
    { pkg: 'numpy', version: '2.1.0', auto: true, reason: 'import', addedAt: 1 },
    { pkg: 'rich', version: null, auto: false, reason: null, addedAt: 2 },
  ],
  ...o,
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let roots: Root[] = [];
let host: HTMLElement;
async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  const r = createRoot(host);
  roots.push(r);
  await act(async () => { r.render(<EnvPanel lessonId="L1" />); });
}
const flush = () => act(async () => { await Promise.resolve(); });
const btn = (t: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === t)!;
afterEach(() => { roots.forEach((r) => act(() => r.unmount())); roots = []; host?.remove(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('EnvPanel', () => {
  it('lists packages with versions and auto marks', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply({ env: env() }));
    await mount();
    const rows = host.querySelectorAll('.env-pkg');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('numpy');
    expect(rows[0].textContent).toContain('2.1.0');
    expect(rows[0].textContent).toContain('added automatically');
    expect((rows[0] as HTMLElement).title).toBe('imported by a block');
    expect(rows[1].textContent).not.toContain('added automatically');
    expect((rows[1] as HTMLElement).title).toBe('');
    expect(host.textContent).toContain('this computer');
  });

  it('reset asks inline then calls DELETE', async () => {
    const f = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ env: env() }))
      .mockResolvedValueOnce(reply({ ok: true }))
      .mockResolvedValueOnce(reply({ env: null }));
    await mount();
    await act(async () => { btn('Reset environment').click(); });
    expect(host.textContent).toContain('Delete the environment?');
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => { btn('Yes').click(); });
    await flush();
    expect(f.mock.calls[1][1]).toMatchObject({ method: 'DELETE' });
    expect(host.textContent).toContain('No environment yet');
  });

  it('reset sends a request the real request guard accepts', async () => {
    const f = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ env: env() }))
      .mockResolvedValueOnce(reply({ ok: true }))
      .mockResolvedValueOnce(reply({ env: null }));
    await mount();
    await act(async () => { btn('Reset environment').click(); });
    await act(async () => { btn('Yes').click(); });
    await flush();
    const { signal: _signal, ...init } = f.mock.calls[1][1] as RequestInit;
    const url = String(f.mock.calls[1][0]);
    expect(init.method).toBe('DELETE');
    expect(proxyVerdict(url, init)).toBeNull();
    expect(proxyVerdict(url, init, ['content-type'])).toMatch(/content-type/);
  });

  it('a refused reset shows the short error and keeps the packages', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ env: env() }))
      .mockResolvedValueOnce(reply({ error: 'forbidden: content-type must be application/json' }, 403));
    await mount();
    await act(async () => { btn('Reset environment').click(); });
    await act(async () => { btn('Yes').click(); });
    await flush();
    expect(host.querySelector('[role=alert]')?.textContent).toBe("Couldn't reset: forbidden: content-type must be application/json");
    expect(host.textContent).toContain('numpy');
    expect(host.textContent).not.toContain('No environment yet');
  });

  it('shows the busy message on 409', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ env: env() }))
      .mockResolvedValueOnce(reply({ error: 'busy' }, 409));
    await mount();
    await act(async () => { btn('Reset environment').click(); });
    await act(async () => { btn('Yes').click(); });
    await flush();
    expect(host.textContent).toContain('Wait for the run to finish');
  });

  it('empty state text', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply({ env: null }));
    await mount();
    expect(host.textContent).toContain('No environment yet. It is created the first time you press Run.');
  });

  it('polls while preparing and stops on unmount', async () => {
    vi.useFakeTimers();
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => reply({ env: env({ preparing: ['scipy'] }) }));
    await mount();
    expect(host.textContent).toContain('Preparing scipy');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(f).toHaveBeenCalledTimes(2);
    act(() => roots.pop()!.unmount());
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('a slow poll landing after a successful reset does not bring the env back', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const slow = new Promise<Response>((r) => { release = () => r(reply({ env: env({ preparing: ['scipy'] }) })); });
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ env: env({ preparing: ['scipy'] }) }))
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce(reply({ ok: true }))
      .mockResolvedValueOnce(reply({ env: null }));
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); // poll in flight
    await act(async () => { btn('Reset environment').click(); });
    await act(async () => { btn('Yes').click(); });
    await flush();
    expect(host.textContent).toContain('No environment yet');
    await act(async () => { release(); await Promise.resolve(); });
    expect(host.textContent).toContain('No environment yet');
    expect(host.querySelectorAll('.env-pkg')).toHaveLength(0);
  });

  it('does not stack polls while one is in flight', async () => {
    vi.useFakeTimers();
    const f = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ env: env({ preparing: ['scipy'] }) }))
      .mockReturnValue(new Promise<Response>(() => {}));
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('a failed re-fetch after reset shows the empty state and an alert', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ env: env() }))
      .mockResolvedValueOnce(reply({ ok: true }))
      .mockResolvedValueOnce(new Response('x', { status: 500, statusText: 'Boom' }));
    await mount();
    await act(async () => { btn('Reset environment').click(); });
    await act(async () => { btn('Yes').click(); });
    await flush();
    expect(host.querySelectorAll('.env-pkg')).toHaveLength(0);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Boom');
  });

  it('loads under StrictMode without an alert', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => {
      await Promise.resolve();
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      return reply({ env: env() });
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    roots.push(r);
    await act(async () => { r.render(<StrictMode><EnvPanel lessonId="L1" /></StrictMode>); });
    await flush();
    expect(f).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll('.env-pkg')).toHaveLength(2);
    expect(host.querySelector('[role=alert]')).toBeNull();
  });

  it('a lesson change re-fetches the new lesson', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => reply({ env: env() }));
    host = document.createElement('div');
    document.body.appendChild(host);
    const r = createRoot(host);
    roots.push(r);
    await act(async () => { r.render(<EnvPanel lessonId="L1" />); });
    await act(async () => { r.render(<EnvPanel lessonId="L2" />); });
    await flush();
    expect(f.mock.calls.map((c) => c[0])).toEqual(['/api/lessons/L1/env', '/api/lessons/L2/env']);
    expect(host.querySelectorAll('.env-pkg')).toHaveLength(2);
  });
});
