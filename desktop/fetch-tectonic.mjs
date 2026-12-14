// Downloads the pinned Tectonic release for macOS (arm64 and x64) into desktop/vendor/tectonic/darwin-<arch>/,
// checking each archive's sha256 against the hashes below. electron-builder ships the build arch's binary
// as extraResources (desktop/electron-builder.yml) and the main process points LERNA_TECTONIC at it.
//
//   node desktop/fetch-tectonic.mjs            # both arches
//   node desktop/fetch-tectonic.mjs arm64      # one arch
//
// To bump the pin: change TECTONIC_VERSION and both hashes. The hashes are the release assets' sha256,
// which GitHub also lists: gh api repos/tectonic-typesetting/tectonic/releases/tags/tectonic@<v> -q '.assets[]|.name+" "+.digest'
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

export const TECTONIC_VERSION = '0.16.9';
const BASE = `https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC_VERSION}`;

export const ASSETS = {
  'darwin-arm64': {
    url: `${BASE}/tectonic-${TECTONIC_VERSION}-aarch64-apple-darwin.tar.gz`,
    sha256: 'edb67c61aba768289f6da441c9e6f523cfaff4f8b2a5708523ef29c543f8e88e',
  },
  'darwin-x64': {
    url: `${BASE}/tectonic-${TECTONIC_VERSION}-x86_64-apple-darwin.tar.gz`,
    sha256: '79d8839fa3594bfea9b2bf2ac0a0455bcc4d0de956a5e5c403107e9a72f79e86',
  },
};

export function assetFor(platform, arch) {
  const a = ASSETS[`${platform}-${arch}`];
  if (!a) throw new Error(`no pinned Tectonic for ${platform}-${arch}`);
  return a;
}

export async function sha256File(file) {
  const h = createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

export async function verifySha256(file, expected) {
  const got = await sha256File(file);
  if (got !== expected) throw new Error(`sha256 mismatch for ${path.basename(file)}: expected ${expected}, got ${got}`);
}

const vendorDir = (arch) => path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor', 'tectonic', `darwin-${arch}`);

/** Fetches one arch unless the same pinned archive is already unpacked there (stamp = its sha256). */
export async function fetchTectonic(arch) {
  const asset = assetFor('darwin', arch);
  const dir = vendorDir(arch);
  const bin = path.join(dir, 'tectonic');
  const stamp = path.join(dir, '.sha256');
  if (fs.existsSync(bin) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === asset.sha256) {
    console.log(`tectonic ${TECTONIC_VERSION} darwin-${arch}: already in ${path.relative(process.cwd(), dir)}`);
    return bin;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-tectonic-'));
  try {
    const archive = path.join(tmp, 'tectonic.tar.gz');
    console.log(`downloading ${asset.url}`);
    const res = await fetch(asset.url, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status} for ${asset.url}`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(archive));
    await verifySha256(archive, asset.sha256); // before anything is unpacked
    const out = path.join(tmp, 'out');
    fs.mkdirSync(out);
    execFileSync('tar', ['-xzf', archive, '-C', out]);
    const extracted = path.join(out, 'tectonic');
    if (!fs.statSync(extracted, { throwIfNoEntry: false })?.isFile()) throw new Error('the archive has no tectonic binary');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(extracted, bin);
    fs.chmodSync(bin, 0o755);
    fs.writeFileSync(stamp, `${asset.sha256}\n`);
    console.log(`tectonic ${TECTONIC_VERSION} darwin-${arch}: sha256 ok -> ${path.relative(process.cwd(), bin)}`);
    return bin;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arches = process.argv.slice(2).length ? process.argv.slice(2) : ['arm64', 'x64'];
  for (const arch of arches) await fetchTectonic(arch);
}
