// Checks a release build the way a downloader's Mac will (run by `npm run desktop:release`):
//   node desktop/verify-signature.mjs [path/to/Lerna.app]
// The signature is valid and from a Developer ID with the hardened runtime, every Mach-O file inside is
// signed, the notarization ticket is stapled, and Gatekeeper accepts the app. Exits 1 on the first failure.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.resolve(process.argv[2] ?? path.join(root, 'desktop/release', `mac-${process.arch}`, 'Lerna.app'));
/** Runs a command; its stdout and stderr together, and whether it exited 0. */
const sh = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const need = (r, what) => { if (!r.ok) throw new Error(`${what}\n${r.out}`); return r.out; };
const ok = (s) => console.log(`[verify] ${s}`);

const MACHO = new Set([0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);
function machOFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { machOFiles(p, out); continue; }
    const fd = fs.openSync(p, 'r');
    const b = Buffer.alloc(4);
    const n = fs.readSync(fd, b, 0, 4, 0);
    fs.closeSync(fd);
    if (n === 4 && MACHO.has(b.readUInt32BE(0))) out.push(p);
  }
  return out;
}

if (!fs.existsSync(app)) { console.error(`no app at ${app}`); process.exit(1); }
try {
  need(sh('codesign', ['--verify', '--deep', '--strict', app]), 'signature is not valid');
  ok('signature valid (deep, strict)');

  const details = need(sh('codesign', ['-dv', '--verbose=2', app]), 'codesign -d failed');
  const who = details.match(/Authority=Developer ID Application:[^\n]*/);
  if (!who) throw new Error(`not signed with a Developer ID:\n${details}`);
  if (!/flags=\S*runtime/.test(details)) throw new Error('the hardened runtime is off');
  ok(`${who[0]} (hardened runtime)`);

  const unsigned = machOFiles(app).filter((p) => !sh('codesign', ['--verify', '--strict', p]).ok);
  if (unsigned.length) throw new Error(`unsigned binaries:\n  ${unsigned.map((p) => path.relative(app, p)).join('\n  ')}`);
  ok('every binary inside is signed');

  need(sh('xcrun', ['stapler', 'validate', app]), 'no stapled notarization ticket');
  ok('notarization ticket stapled');

  const gk = sh('spctl', ['--assess', '--type', 'execute', '--verbose=4', app]);
  if (!gk.ok || !/Notarized Developer ID/.test(gk.out)) throw new Error(`Gatekeeper refused it:\n${gk.out}`);
  ok('Gatekeeper: accepted (Notarized Developer ID)');
  console.log('[verify] PASS');
} catch (err) {
  console.error(`[verify] FAIL: ${err.message}`);
  process.exit(1);
}
