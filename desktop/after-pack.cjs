// electron-builder afterPack hook (before signing): copies the Next standalone server into
// Lerna.app/Contents/Resources/standalone. Not done with extraResources because electron-builder drops
// node_modules folders from extraResources, and the standalone output needs both its node_modules and the
// relative symlink .next/node_modules/better-sqlite3-<hash> -> ../../node_modules/better-sqlite3 (kept
// verbatim here).
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  const root = path.resolve(__dirname, '..');
  const from = path.join(root, '.next/standalone');
  if (!fs.existsSync(path.join(from, 'server.js'))) throw new Error('.next/standalone/server.js is missing: run `npm run desktop:prepare`');
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const to = path.join(app, 'Contents', 'Resources', 'standalone');
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  const link = fs.readdirSync(path.join(to, '.next', 'node_modules')).find((n) => n.startsWith('better-sqlite3'));
  if (!link || !fs.existsSync(path.join(to, '.next', 'node_modules', link, 'package.json'))) {
    throw new Error('better-sqlite3 symlink did not survive the copy into the app');
  }
  // Electron's sample app, copied along from electronDist; Lerna's app is app.asar.
  fs.rmSync(path.join(app, 'Contents', 'Resources', 'default_app.asar'), { force: true });
  console.log(`  • copied .next/standalone -> ${path.relative(root, to)} (better-sqlite3 link: ${fs.readlinkSync(path.join(to, '.next', 'node_modules', link))})`);
};
