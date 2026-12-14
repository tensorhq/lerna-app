// A stand-in for the desktop server process (run with tsx): holds the server lock, has a `claude` child
// running, and exits when its parent goes away (stdin closes). See tests/shutdown.test.ts.
import { serverLock } from '@/lib/lock';
import { createCliRunner } from '@/lib/claude/runner';
import { exitWhenOrphaned } from '@/lib/shutdown';

const lock = serverLock();
if (!lock.ok) throw new Error('lock not acquired');
void createCliRunner(process.env.FAKE_BIN!).run({ prompt: 'x', tools: 'none' })[Symbol.asyncIterator]().next();
if (process.env.WATCH_STDIN === '1') exitWhenOrphaned(process.stdin);
process.stdout.write('ready\n');
setInterval(() => {}, 1000);
