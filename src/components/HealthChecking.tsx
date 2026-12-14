/** Placeholder while useHealthGate() waits for /api/health. */
export function HealthChecking() {
  return (
    <main className="home">
      <header className="home-head">
        <p className="brand">Lerna</p>
        <p className="muted" role="status">Checking Claude Code…</p>
      </header>
    </main>
  );
}
