import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Standalone: a self-contained server.js + traced node_modules, which the desktop app runs inside Electron.
  output: 'standalone',
  serverExternalPackages: ['better-sqlite3', 'pdfjs-dist'],
  experimental: {
    // Every /api request passes through src/proxy.ts, and Next buffers a proxied body only up to this size
    // (10 MB by default), silently cutting the rest. Uploads are base64 JSON (4/3 of the file), so a 50 MB
    // paper PDF needs ~67 MB plus JSON: 80 MB, in bytes (Next accepts a number or a string like "80mb").
    proxyClientMaxBodySize: 80 * 1024 * 1024,
  },
  // Kept out of the standalone output (and so out of the desktop app), for every route:
  // - project folders: the book export/open routes' dynamic paths make Turbopack trace project files they
  //   never read at runtime (they only touch ~/.lerna and spawn tectonic/open). That once pulled
  //   desktop/release (a previous Lerna.app) into the next app, which broke codesign. desktop/build.mjs
  //   fails the build if anything like that gets through again. Tectonic ships via extraResources.
  // - sharp/@img (~29 MB): only next/image optimization uses them, and Lerna doesn't.
  outputFileTracingExcludes: {
    '*': [
      'src/**/*', 'docs/**/*', 'desktop/**/*', 'tests/**/*', 'spike/**/*', 'scripts/**/*', '.superpowers/**/*', 'site/**/*', '.github/**/*',
      '.git/**/*', 'README.md', 'AGENTS.md', 'LICENSE', 'tsconfig*.json', 'tsconfig.tsbuildinfo', 'vitest.config.ts',
      // Root files some route's dynamic paths trace (only the compiled config, in required-server-files, is used).
      'next.config.ts', 'package-lock.json',
      'node_modules/sharp/**/*', 'node_modules/@img/**/*',
    ],
  },
};

export default nextConfig;
