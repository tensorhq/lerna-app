import { describe, it, expect } from 'vitest';
import { findClaude } from '@/lib/claude/locate';

const HOME = '/Users/me';
const deps = (o: { setting?: string | null; shell?: string | null; present: string[] }) => {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      setting: o.setting ?? null,
      loginShellLookup: () => { calls.push('shell'); return o.shell ?? null; },
      exists: (p: string) => o.present.includes(p),
      home: HOME,
    },
  };
};

describe('findClaude', () => {
  it('prefers the saved setting', () => {
    const { deps: d, calls } = deps({ setting: '/opt/x/claude', shell: '/usr/local/bin/claude', present: ['/opt/x/claude', '/usr/local/bin/claude'] });
    expect(findClaude(d)).toBe('/opt/x/claude');
    expect(calls).toEqual([]); // the login shell is not spawned when the setting wins
  });

  it('then the login shell', () => {
    const { deps: d } = deps({ shell: '/nix/bin/claude', present: ['/nix/bin/claude', `${HOME}/.local/bin/claude`] });
    expect(findClaude(d)).toBe('/nix/bin/claude');
  });

  it('then the known locations, in order', () => {
    const all = [`${HOME}/.local/bin/claude`, `${HOME}/.claude/local/claude`, '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
    for (let i = 0; i < all.length; i++) {
      const { deps: d } = deps({ present: all.slice(i) });
      expect(findClaude(d)).toBe(all[i]);
    }
  });

  it('skips missing paths: a stale setting, a shell answer that is not a file, and absent known locations', () => {
    const { deps: d } = deps({ setting: '/gone/claude', shell: '/also/gone', present: ['/usr/local/bin/claude'] });
    expect(findClaude(d)).toBe('/usr/local/bin/claude');
  });

  it('ignores a non-absolute shell answer (an alias or function)', () => {
    const { deps: d } = deps({ shell: 'claude', present: ['claude', '/opt/homebrew/bin/claude'] });
    expect(findClaude(d)).toBe('/opt/homebrew/bin/claude');
  });

  it('returns null when nothing is found', () => {
    const { deps: d } = deps({ setting: '', present: [] });
    expect(findClaude(d)).toBeNull();
  });
});
