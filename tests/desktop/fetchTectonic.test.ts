import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error: plain .mjs build script, no type declarations
import { ASSETS, TECTONIC_VERSION, assetFor, sha256File, verifySha256 } from '../../desktop/fetch-tectonic.mjs';

const tmpFile = (content: string) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-tect-')), 'x.tar.gz');
  fs.writeFileSync(f, content);
  return f;
};
// sha256("hello\n")
const HELLO = '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03';

describe('fetch-tectonic', () => {
  it('pins one release with a sha256 for darwin arm64 and x64', () => {
    expect(TECTONIC_VERSION).toBe('0.16.9');
    for (const arch of ['arm64', 'x64']) {
      const a = assetFor('darwin', arch);
      expect(a.url).toMatch(/^https:\/\/github\.com\/tectonic-typesetting\/tectonic\/releases\/download\/tectonic%400\.16\.9\/tectonic-0\.16\.9-(aarch64|x86_64)-apple-darwin\.tar\.gz$/);
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(ASSETS['darwin-arm64'].sha256).not.toBe(ASSETS['darwin-x64'].sha256);
  });

  it('has no asset for other platforms', () => {
    expect(() => assetFor('linux', 'x64')).toThrow(/no pinned Tectonic/);
  });

  it('hashes a file', async () => {
    expect(await sha256File(tmpFile('hello\n'))).toBe(HELLO);
  });

  it('accepts a matching hash and rejects a mismatch', async () => {
    const f = tmpFile('hello\n');
    await expect(verifySha256(f, HELLO)).resolves.toBeUndefined();
    await expect(verifySha256(f, '0'.repeat(64))).rejects.toThrow(/sha256 mismatch/);
  });
});
