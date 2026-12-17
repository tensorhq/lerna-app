export type RunOpts = {
  prompt: string;
  resume?: string;
  fork?: boolean;
  appendSystemPrompt?: string;
  model?: string;
  tools: 'web' | 'none';
  /**
   * A lesson's attached code folders (absolute, real paths). Only with `tools: 'web'`: Claude may Read,
   * Grep and Glob inside them, and nowhere else.
   */
  readDirs?: string[];
  /** The attached folders whose "Claude can edit files here" switch is on (a subset of `readDirs`). */
  writeDirs?: string[];
};

/** Files Claude may never read (or edit), even inside an attached folder. */
export const SECRET_PATTERNS = [
  '**/.env*',
  '**/*.pem',
  '**/*.key',
  '**/id_rsa*',
  '**/id_ed25519*',
  '**/.ssh/**',
  '**/.aws/**',
  '**/.netrc',
  '**/*credentials*',
  '**/.npmrc',
  '**/.pypirc',
  '**/.git/config', // remote URLs can carry tokens
  '**/*.p12',
  '**/*.pfx',
  '**/.pgpass',
  '**/*.tfstate*',
];

/**
 * One SECRET_PATTERNS glob as a regex, with Claude Code's rule semantics: a leading `**\/` is any depth
 * (including none), a trailing `/**` is everything below, `*` stays within one path segment. Two
 * deliberate widenings, since this only ever withholds a path: a trailing `/**` also matches the folder
 * itself (`~/.ssh` is as secret as what's in it), and matching ignores case (macOS file names do).
 */
function secretRegex(glob: string): RegExp {
  let g = glob;
  let head = '^';
  let tail = '$';
  if (g.startsWith('**/')) { head = '^(?:.*/)?'; g = g.slice(3); }
  if (g.endsWith('/**')) { tail = '(?:/.*)?$'; g = g.slice(0, -3); }
  const body = g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*');
  return new RegExp(head + body + tail, 'i');
}
const SECRET_REGEXES = SECRET_PATTERNS.map(secretRegex);

/** The path (absolute) is one Claude may never read: it matches a SECRET_PATTERNS entry. */
export function isSecretPath(p: string): boolean {
  const s = p.length > 1 ? p.replace(/\/+$/, '') : p;
  return SECRET_REGEXES.some((r) => r.test(s));
}

/**
 * Files Claude may never edit when a folder is writable, even inside it: shell startup files and launch
 * agents run code later, outside any permission check.
 */
export const NO_EDIT_PATTERNS = ['**/.zshrc', '**/.zprofile', '**/.bash*', '**/.profile', '**/Library/LaunchAgents/**'];

/**
 * A permission rule's path for an absolute folder: `//abs/**`. In Claude Code rules a single leading `/`
 * is relative to the settings file; `//` is the filesystem root.
 */
const under = (dir: string) => `/${dir.replace(/\/+$/, '')}/**`;

/** `a` is `b` or a folder inside it. */
const within = (a: string, b: string) => a === b || a.startsWith(`${b.replace(/\/+$/, '')}/`);

/**
 * Args for a lesson with code folders. Security (verified with real claude in
 * tests/claude/folders.real.test.ts): never a bare `Read`/`Grep`/`Glob`/`Edit`/`Write` allow (a bare Read
 * reads outside the folder), only path-scoped ones; `Edit(...)` rules cover every file-editing tool and
 * `Write(...)` rules are ignored by Claude Code, so only `Edit(...)` is used; `Bash` is never enabled.
 */
function folderArgs(readDirs: string[], writeDirs: string[]): string[] {
  const writable = readDirs.filter((d) => writeDirs.includes(d));
  const tools = ['WebSearch', 'WebFetch', 'Read', 'Grep', 'Glob', ...(writable.length ? ['Edit', 'Write'] : [])];
  const allow = ['WebSearch,WebFetch'];
  for (const d of readDirs) {
    allow.push(`Read(${under(d)})`, `Grep(${under(d)})`, `Glob(${under(d)})`);
    if (writable.includes(d)) allow.push(`Edit(${under(d)})`);
  }
  const deny = SECRET_PATTERNS.map((p) => `Read(${p})`);
  if (writable.length) {
    deny.push(...SECRET_PATTERNS.map((p) => `Edit(${p})`), 'Edit(**/.git/**)', ...NO_EDIT_PATTERNS.map((p) => `Edit(${p})`));
    // `Edit(//proj/**)` also matches a read-only `/proj/sub`: deny edits there (deny beats allow). A
    // read-only folder that holds an editable one is left alone: it has no Edit allow of its own, and a
    // deny on it would also block the editable folder inside.
    for (const d of readDirs) {
      if (!writable.includes(d) && !writable.some((w) => within(w, d))) deny.push(`Edit(${under(d)})`);
    }
  }
  return [
    '--tools', ...tools,
    '--allowedTools', ...allow,
    ...readDirs.flatMap((d) => ['--add-dir', d]),
    // blockReadsOutsideWorkingDirectories: defense in depth on top of the path-scoped allows (the
    // working directories are the session's cwd and the --add-dir folders).
    '--settings', JSON.stringify({ permissions: { deny, blockReadsOutsideWorkingDirectories: true } }),
  ];
}

/** CLI args for a run. The prompt itself goes on stdin (see createCliRunner). */
export function buildArgs(o: RunOpts): string[] {
  const a = [
    '-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
    '--strict-mcp-config', '--setting-sources', '',
  ];
  if (o.tools === 'web' && o.readDirs?.length) a.push(...folderArgs(o.readDirs, o.writeDirs ?? []));
  else if (o.tools === 'web') a.push('--tools', 'WebSearch', 'WebFetch', '--allowedTools', 'WebSearch,WebFetch');
  else a.push('--tools', '');
  if (o.model) a.push('--model', o.model);
  if (o.appendSystemPrompt) a.push('--append-system-prompt', o.appendSystemPrompt);
  if (o.resume) a.push('--resume', o.resume);
  if (o.resume && o.fork) a.push('--fork-session');
  // The prompt is NOT in argv: the runner writes it to stdin (argv strings are capped at 128 KiB on
  // Linux, and rebuild prompts can exceed that). Verified with -p + stream-json, incl. --resume/--fork-session.
  return a;
}
