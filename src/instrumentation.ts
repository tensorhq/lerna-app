/** Runs once when the Next server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { serverLock } = await import('@/lib/lock');
  // Claim ~/.lerna at startup, so a second Lerna (app or dev server) sees it before this one serves anything.
  serverLock();
  if (process.env.LERNA_DESKTOP === '1') {
    // Spawned by Electron with a stdin pipe (desktop/server.ts): exit when Electron goes away.
    const { exitWhenOrphaned } = await import('@/lib/shutdown');
    exitWhenOrphaned();
  }
}
