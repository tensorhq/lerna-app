import type { Health } from '@/lib/health';

const cls = (v: boolean | null | undefined, ran: boolean) => (v ? 'pass' : ran ? 'fail' : 'skip');

/** The preflight checks as a list: for an SSH host, the connection and helper come first. */
export function HealthChecks({ h }: { h: Health }) {
  const ssh = h.transport === 'ssh';
  const reached = !ssh || !!h.reachable;
  const helperOk = !ssh || !!h.helper;
  return (
    <ul className="checks">
      {ssh && (
        <>
          <li className={cls(h.reachable, true)}>
            <strong>SSH to {h.host}</strong> <span className="muted">{h.reachable ? 'connected without a prompt' : 'failed'}</span>
          </li>
          <li className={cls(h.helper, reached)}>
            <strong>Lerna helper</strong> <span className="muted">{h.helper ? 'current' : h.helper === false ? 'not installed' : 'not checked'}</span>
          </li>
        </>
      )}
      <li className={cls(!!h.version, reached && helperOk)}>
        <strong>Claude Code{ssh ? ' on the server' : ''}</strong>{' '}
        {h.version ? <span className="muted">{h.version}{ssh ? '' : <> · <code>{h.path}</code></>}</span> : <span className="muted">{reached && helperOk ? 'not found' : 'not checked'}</span>}
      </li>
      <li className={cls(h.loggedIn, !!h.version)}>
        <strong>Logged in</strong>{' '}
        <span className="muted">{h.loggedIn ? 'yes' : h.loggedIn === false ? 'no' : 'not checked'}</span>
      </li>
    </ul>
  );
}
