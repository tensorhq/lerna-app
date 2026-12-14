#!/usr/bin/env node
// Fake `claude` CLI for runner tests. Behavior chosen by FAKE_CLAUDE_MODE.
const mode = process.env.FAKE_CLAUDE_MODE || 'ok';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const init = () => out({ type: 'system', subtype: 'init', session_id: 'sess-1' });
const delta = (t) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } });
const result = (text) => out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: 'sess-1' });

if (mode === 'ok') { init(); delta('Hello'); delta(' world'); result('Hello world'); }
else if (mode === 'slow') { init(); setTimeout(() => result('slow'), 150); }
else if (mode === 'env') {
  init();
  result(JSON.stringify({ key: process.env.ANTHROPIC_API_KEY ?? null, token: process.env.ANTHROPIC_AUTH_TOKEN ?? null, electron: process.env.ELECTRON_RUN_AS_NODE ?? null, cwd: process.cwd() }));
} else if (mode === 'args') { init(); result(JSON.stringify(process.argv.slice(2))); }
else if (mode === 'stdin') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { input += d; });
  process.stdin.on('end', () => { init(); result(JSON.stringify({ args: process.argv.slice(2), stdin: input })); });
}
else if (mode === 'logged_out') { process.stderr.write('Not logged in · Please run /login\n'); process.exit(1); }
else if (mode === 'rate_limit') { process.stderr.write('5-hour usage limit reached\n'); process.exit(1); }
else if (mode === 'missing') {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['No conversation found with session ID: 0'], startup_failure_reason: 'resume_target_not_found', session_id: '0' });
  process.stderr.write('No conversation found with session ID: 0\n');
  process.exit(1);
} else if (mode === 'blanks') { process.stderr.write('\n\n\nkaboom\n\n \n\nmore\n\n'); process.exit(2); }
else if (mode === 'crash') { process.stderr.write('kaboom\n'); process.exit(2); }
else if (mode === 'hang') {
  if (process.env.FAKE_CLAUDE_PIDFILE) (await import('node:fs')).writeFileSync(process.env.FAKE_CLAUDE_PIDFILE, String(process.pid));
  init(); setInterval(() => {}, 1000);
}
