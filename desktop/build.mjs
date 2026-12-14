// Prepares the desktop app after `next build`:
//  1. copies .next/static (and public/, if any) into the standalone output, which server.js serves from;
//  2. bundles desktop/main.ts to desktop/dist/main.mjs, with the package.json electron-builder packages
//     (desktop/dist is its app folder; see desktop/electron-builder.yml);
//  3. checks that better-sqlite3 in the standalone output loads under Electron's Node.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const standalone = path.join(root, '.next/standalone');
if (!fs.existsSync(path.join(standalone, 'server.js'))) {
  throw new Error('.next/standalone/server.js is missing: run `next build` with output: "standalone" first');
}

// Only the server belongs in the standalone output. A dynamic path in a route can make Next trace project
// folders into it; desktop/release (a previous Lerna.app) then ends up inside the new app and codesign fails.
const allowedTop = new Set(['.next', 'node_modules', 'package.json', 'server.js', 'public']);
const stray = fs.readdirSync(standalone).filter((n) => !allowedTop.has(n));
const apps = [];
const findApps = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (e.name.endsWith('.app')) apps.push(path.relative(root, p));
    else findApps(p);
  }
};
findApps(standalone);
if (stray.length || apps.length) {
  throw new Error(
    `.next/standalone contains files that are not part of the server: ${[...stray, ...apps].join(', ')}.\n` +
    'Add them to outputFileTracingExcludes in next.config.ts.',
  );
}

const copy = (from, to) => {
  if (!fs.existsSync(from)) return;
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
  console.log(`copied ${path.relative(root, from)} -> ${path.relative(root, to)}`);
};
copy(path.join(root, '.next/static'), path.join(standalone, '.next/static'));
copy(path.join(root, 'public'), path.join(standalone, 'public'));

await build({
  entryPoints: [path.join(root, 'desktop/main.ts')],
  outfile: path.join(root, 'desktop/dist/main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['electron'],
  logLevel: 'info',
});

// The packaged app's own package.json: no dependencies (the server's node_modules ship inside the
// standalone output as extraResources), so electron-builder installs and rebuilds nothing.
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.writeFileSync(path.join(root, 'desktop/dist/package.json'), JSON.stringify({
  name: 'lerna',
  productName: rootPkg.productName,
  version: rootPkg.version,
  description: 'Learn anything with a teacher, on your Claude Code subscription',
  private: true,
  type: 'module',
  main: 'main.mjs',
}, null, 2) + '\n');

// better-sqlite3 >= 12 ships N-API prebuilds, so the same binary serves system Node and Electron.
// Fail the build loudly if that ever stops being true (e.g. a downgrade to an ABI-specific build).
const electron = createRequire(import.meta.url)('electron'); // the binary's path when required from Node
const out = execFileSync(electron, ['-e', "const D=require('better-sqlite3'); new D(':memory:').prepare('select 1').get(); console.log('ok', process.versions.electron)"], {
  cwd: standalone,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
}).toString().trim();
console.log(`better-sqlite3 under Electron: ${out}`);
