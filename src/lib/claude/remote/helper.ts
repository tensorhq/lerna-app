import { spawn } from 'node:child_process';
import { childEnv } from '../runner';
import { sshBaseArgs, sshControlDir, sshDestination } from '../transport';
import { RUNNER_SCRIPT, RUNNER_VERSION } from '@/lib/run/runnerScript';

/**
 * The helper Lerna keeps on an SSH host at `~/.lerna-remote/bin/lerna-claude`. HELPER_SCRIPT is
 * `lerna-claude.sh` (next to this file) verbatim: the standalone build doesn't ship src/, so the script
 * lives here as a string, and a test checks the two match. Edit both, and bump HELPER_VERSION in both
 * (and the `# lerna-claude-end v<N>` last line, which proves a complete install). The script's
 * RUNNER_VERSION must equal runnerScript.ts's: `--version` fails until the matching runner is installed.
 */
export const HELPER_VERSION = 2;
export const HELPER_PATH = '~/.lerna-remote/bin/lerna-claude';
export const RUNNER_PATH = '~/.lerna-remote/bin/lerna_runner.py';

export const HELPER_SCRIPT = String.raw`#!/bin/sh
# lerna-claude: Lerna's helper on an SSH host (installed by Lerna at ~/.lerna-remote/bin/lerna-claude).
#   lerna-claude --version    (prints lerna-claude <HELPER_VERSION> runner <RUNNER_VERSION>)
#   lerna-claude <install-id> <claude args...>    (the prompt comes on stdin)
#   lerna-claude --exec <install-id> <tool> <dir> [args...]    (<tool> is uv or runner)
# Runs claude in ~/.lerna-remote/<install-id>/workspace. --exec runs uv <args...>, or the lesson runner
# (runner <dir> <envDir>: <envDir>/.venv/bin/python on ~/.lerna-remote/bin/lerna_runner.py), in <dir>: an
# absolute path, or lessons/<lessonId> for ~/.lerna-remote/<install-id>/lessons/<lessonId>. Either way
# without API-key env vars, killed when the SSH session goes away, exiting with the child's status.
# POSIX sh. Kept in sync with src/lib/claude/remote/helper.ts.
HELPER_VERSION=2
RUNNER_VERSION=2
root="$HOME/.lerna-remote"

if [ "$1" = "--version" ]; then
  # Only a complete file reports its version: an install cut short is then replaced on the next check.
  # The runner is installed just before the helper, and must be complete and current too.
  if [ "$(tail -n 1 "$0")" != "# lerna-claude-end v$HELPER_VERSION" ] ||
    [ "$(tail -n 1 "$root/bin/lerna_runner.py" 2>/dev/null)" != "# lerna-runner-end v$RUNNER_VERSION" ]; then
    echo "lerna-claude: incomplete install" >&2
    exit 3
  fi
  echo "lerna-claude $HELPER_VERSION runner $RUNNER_VERSION"
  exit 0
fi

# find_bin <name> <places...>: the path found last time ($root/<name>-path), then the login shell's PATH,
# then the given places. Prints the absolute path; fails when it is nowhere.
find_bin() {
  fb_name=$1
  shift
  fb=
  if [ -f "$root/$fb_name-path" ]; then
    fb=$(cat "$root/$fb_name-path")
    [ -x "$fb" ] || fb=
  fi
  if [ -z "$fb" ]; then
    sh_=$SHELL
    [ -n "$sh_" ] || sh_=/bin/sh
    fb=$("$sh_" -lc "command -v $fb_name" </dev/null 2>/dev/null | grep '^/' | tail -n 1)
    [ -n "$fb" ] && [ -x "$fb" ] || fb=
    if [ -z "$fb" ]; then
      for p in "$@"; do
        if [ -x "$p" ]; then fb=$p; break; fi
      done
    fi
    [ -n "$fb" ] || return 1
    printf '%s\n' "$fb" > "$root/$fb_name-path" 2>/dev/null
  fi
  printf '%s\n' "$fb"
}

# folder_of <dir>: an absolute path as is, lessons/<lessonId> as the install's lesson folder. Fails on
# anything else.
folder_of() {
  case "$1" in
    lessons/ | lessons/*[!A-Za-z0-9_-]*) return 1 ;;
    lessons/*) printf '%s\n' "$root/$id/$1" ;;
    # Absolute paths are trusted: Lerna sends only attached code folders and env dirs (the TS side is the
    # trust boundary).
    /*) printf '%s\n' "$1" ;;
    *) return 1 ;;
  esac
}

# launch <command...>: runs it with our stdin, kills it when the SSH session goes away, and exits with its
# status.
launch() {
  parent=$PPID

  # Set before the child starts, so a signal can't arrive between the launch and the trap.
  cpid=
  stop=
  trap 'stop=1; [ -n "$cpid" ] && kill -TERM "$cpid" 2>/dev/null' HUP INT TERM

  # The child in the background with our stdin (a background job's stdin would otherwise be /dev/null).
  exec 3<&0
  "$@" <&3 3<&- &
  cpid=$!
  exec 3<&- </dev/null
  [ -n "$stop" ] && kill -TERM "$cpid" 2>/dev/null

  # Watcher: once a second, check that the SSH session is still there: the parent process is alive, and
  # stderr can still be written (with a shared ControlMaster connection the parent sshd outlives a closed
  # session, but the session's pipes are closed). A newline on stderr is harmless: Lerna trims stderr.
  (
    while sleep 1 </dev/null >/dev/null 2>&1; do
      kill -0 "$cpid" 2>/dev/null || exit 0
      if kill -0 "$parent" 2>/dev/null && (printf '\n' >&2); then continue; fi
      kill -TERM "$cpid" 2>/dev/null
      n=0
      while kill -0 "$cpid" 2>/dev/null && [ $n -lt 30 ]; do sleep 0.1 </dev/null >/dev/null 2>&1 || sleep 1; n=$((n + 1)); done
      kill -KILL "$cpid" 2>/dev/null
      exit 0
    done
  ) >/dev/null &
  wpid=$!

  wait "$cpid"
  status=$?
  # wait returns early when a trapped signal arrives: wait again until the child is gone.
  while kill -0 "$cpid" 2>/dev/null; do
    wait "$cpid"
    status=$?
  done
  kill "$wpid" 2>/dev/null
  exit $status
}

mode=claude
if [ "$1" = "--exec" ]; then
  mode=exec
  shift
fi

id=$1
case "$id" in
  '' | *[!A-Za-z0-9_-]*) echo "lerna-claude: bad install id" >&2; exit 2 ;;
esac
shift

unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN

if [ "$mode" = exec ]; then
  usage="usage: lerna-claude --exec <install-id> uv <dir> [args...] | runner <dir> <envDir>"
  [ $# -ge 2 ] || { echo "lerna-claude: $usage" >&2; exit 2; }
  tool=$1
  case "$tool" in
    uv) ;;
    runner) [ $# -eq 3 ] || { echo "lerna-claude: $usage" >&2; exit 2; } ;;
    *) echo "lerna-claude: unknown tool $tool" >&2; exit 2 ;;
  esac
  dir=$(folder_of "$2") || { echo "lerna-claude: bad folder $2" >&2; exit 2; }
  if [ "$tool" = runner ]; then
    envdir=$(folder_of "$3") || { echo "lerna-claude: bad environment folder $3" >&2; exit 2; }
  fi
  # Only Lerna's own lesson folders are created; an absolute folder must already be there.
  case "$2" in
    lessons/*) mkdir -p "$dir" 2>/dev/null ;;
  esac
  cd "$dir" || { echo "lerna-claude: cannot use $dir" >&2; exit 1; }
  shift 2

  if [ "$tool" = uv ]; then
    mkdir -p "$root" 2>/dev/null
    bin=$(find_bin uv "$HOME/.local/bin/uv" "$HOME/.cargo/bin/uv" /opt/homebrew/bin/uv /usr/local/bin/uv) || {
      echo "lerna-claude: uv not found on this server" >&2
      exit 127
    }
    launch "$bin" "$@"
  fi

  py="$envdir/.venv/bin/python"
  if [ ! -x "$py" ]; then
    echo "lerna-claude: no environment at $envdir" >&2
    exit 127
  fi
  MPLBACKEND=Agg
  export MPLBACKEND
  launch "$py" -u "$root/bin/lerna_runner.py"
fi

ws="$root/$id/workspace"
mkdir -p "$ws" && cd "$ws" || { echo "lerna-claude: cannot use $ws" >&2; exit 1; }

# Find claude: the path found last time, then the login shell's PATH, then the usual install places.
bin=$(find_bin claude "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" /opt/homebrew/bin/claude /usr/local/bin/claude) || {
  echo "lerna-claude: claude not found on this server" >&2
  exit 127
}

# An npm/nvm install starts with #!/usr/bin/env node, and node sits next to claude, which sshd's PATH may lack.
PATH="$(dirname "$bin"):$PATH"
export PATH

launch "$bin" "$@"
# lerna-claude-end v2
`;

export type RemoteResult = { code: number | null; stdout: string; stderr: string; /** stdout hit `maxBytes` and was cut */ truncated?: boolean };
/** Runs `command` through the remote login shell on `host`, `stdin` on its stdin. Rejects only if ssh can't start. */
export type RemoteRun = (host: string, command: string, stdin?: string, timeoutMs?: number, maxBytes?: number) => Promise<RemoteResult>;

/** The real RemoteRun: the system ssh, with the shared connection options (BatchMode, ControlMaster...). */
export const sshRun: RemoteRun = (host, command, stdin, timeoutMs = 20_000, maxBytes = 1 << 20) =>
  new Promise((resolve, reject) => {
    const child = spawn('ssh', [...sshBaseArgs(sshControlDir()), '--', sshDestination(host), command], { env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      if (stdout.length + d.length > maxBytes) { truncated = true; stdout += d.slice(0, Math.max(0, maxBytes - stdout.length)); } else stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { if (stderr.length < 1 << 20) stderr += d; });
    const timer = setTimeout(() => { stderr += `\nTimed out after ${timeoutMs / 1000} s`; child.kill('SIGTERM'); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, ...(truncated ? { truncated } : {}) }); });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ?? '');
  });

const firstLine = (s: string) => s.trim().split('\n')[0]?.slice(0, 300) ?? '';
/** The last line: a remote shell's startup files may print before the helper does. */
const lastLine = (s: string) => s.trim().split('\n').at(-1)?.trim() ?? '';

/**
 * Makes sure the host has this version of the helper and runner: `lerna-claude --version`, and when that
 * isn't `lerna-claude <HELPER_VERSION> runner <RUNNER_VERSION>`, installs the runner and then the script
 * over the same connection (stdin, no scp). Each new file is written next to the old one and renamed over
 * it, so helpers and runners already running are untouched.
 */
export async function ensureHelper(host: string, run: RemoteRun = sshRun): Promise<void> {
  // Both versions: a runner bump alone must still reinstall.
  const want = `lerna-claude ${HELPER_VERSION} runner ${RUNNER_VERSION}`;
  const check = await run(host, `${HELPER_PATH} --version`);
  if (check.code === 0 && lastLine(check.stdout) === want) return;
  const dir = '~/.lerna-remote/bin';
  // Each file is renamed into place only if all of it arrived (a dropped connection gives `cat` an early
  // EOF). The runner goes first, so a current helper implies a current runner.
  const put = async (target: string, marker: string, content: string, exec: boolean) => {
    const tmp = `${target}.tmp`;
    const r = await run(host, `mkdir -p ${dir} && cat > ${tmp} && [ "$(tail -n 1 ${tmp})" = '${marker}' ]${exec ? ` && chmod +x ${tmp}` : ''} && mv -f ${tmp} ${target}`, content);
    if (r.code !== 0) throw new Error(firstLine(r.stderr || r.stdout) || `the install didn't complete (exit ${r.code})`);
  };
  await put(RUNNER_PATH, `# lerna-runner-end v${RUNNER_VERSION}`, RUNNER_SCRIPT, false);
  await put(HELPER_PATH, `# lerna-claude-end v${HELPER_VERSION}`, HELPER_SCRIPT, true);
  const again = await run(host, `${HELPER_PATH} --version`);
  if (again.code !== 0 || lastLine(again.stdout) !== want) throw new Error(firstLine(again.stderr || again.stdout) || `the installed helper doesn't run (exit ${again.code})`);
}
