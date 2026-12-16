import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childEnv } from './runner';

/**
 * Finds the `claude` binary. Apps opened from the Dock don't get the shell's PATH, so the order is:
 * the saved setting (`claude_path`), then `$SHELL -lc 'command -v claude'`, then the known install locations.
 * Pure: every effect comes in through `deps`.
 */
export type LocateDeps = {
  setting: string | null;
  loginShellLookup: () => string | null;
  exists: (p: string) => boolean;
  home: string;
};

export function knownLocations(home: string): string[] {
  return [
    path.join(home, '.local/bin/claude'),
    path.join(home, '.claude/local/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ];
}

export function findClaude(deps: LocateDeps): string | null {
  return findBinary(deps, knownLocations(deps.home));
}

/** The lookup order shared by claude and uv: the setting, the login shell's answer, then the known places. */
export function findBinary(deps: LocateDeps, known: string[]): string | null {
  const ok = (p: string | null | undefined): p is string => !!p && path.isAbsolute(p) && deps.exists(p);
  if (ok(deps.setting)) return deps.setting;
  const fromShell = deps.loginShellLookup()?.trim();
  if (ok(fromShell)) return fromShell;
  return known.find((p) => deps.exists(p)) ?? null;
}

/** An executable regular file (follows symlinks: ~/.local/bin/claude is one). */
export function isExecutable(p: string): boolean {
  try {
    if (!fs.statSync(p).isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `$SHELL -lc 'command -v <name>'` (name is a closed union: claude, uv or gh), 5 s at most. Profile scripts may print; the answer is the last absolute line. */
export function loginShellLookup(name: 'claude' | 'uv' | 'gh' = 'claude'): string | null {
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  try {
    const out = execFileSync(/*turbopackIgnore: true*/ shell, ['-lc', `command -v ${name}`], {
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env: childEnv(),
    });
    return out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('/')).at(-1) ?? null;
  } catch {
    return null;
  }
}

/** Where `gh` lives when the login shell can't say. */
export function GH_KNOWN(_home: string): string[] {
  return ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'];
}

/** findClaude with the real machine. */
export function locateClaude(setting: string | null): string | null {
  return findClaude({ setting, loginShellLookup: () => loginShellLookup('claude'), exists: isExecutable, home: os.homedir() });
}
