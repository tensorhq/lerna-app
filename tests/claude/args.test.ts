import { describe, it, expect } from 'vitest';
import { buildArgs, isSecretPath } from '@/lib/claude/args';

describe('buildArgs', () => {
  it('web tools → --tools WebSearch WebFetch --allowedTools WebSearch,WebFetch', () => {
    const a = buildArgs({ prompt: 'hi', tools: 'web' });
    const i = a.indexOf('--tools');
    expect(a.slice(i, i + 3)).toEqual(['--tools', 'WebSearch', 'WebFetch']);
    const j = a.indexOf('--allowedTools');
    expect(a[j + 1]).toBe('WebSearch,WebFetch');
  });
  it('none → --tools "" and no --allowedTools', () => {
    const a = buildArgs({ prompt: 'hi', tools: 'none' });
    expect(a[a.indexOf('--tools') + 1]).toBe('');
    expect(a).not.toContain('--allowedTools');
  });
  it('always sets --setting-sources "" and never puts the prompt in argv (it goes on stdin)', () => {
    const a = buildArgs({ prompt: '--weird prompt', tools: 'web' });
    expect(a.slice(0, 6)).toEqual(['-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--strict-mcp-config']);
    expect(a[a.indexOf('--setting-sources') + 1]).toBe('');
    expect(a).not.toContain('--weird prompt');
    expect(a).not.toContain('--');
    expect(a.slice(-2)).toEqual(['--allowedTools', 'WebSearch,WebFetch']);
  });
  it('resume+fork adds --resume <id> --fork-session', () => {
    const a = buildArgs({ prompt: 'x', tools: 'none', resume: 'abc', fork: true });
    expect(a[a.indexOf('--resume') + 1]).toBe('abc');
    expect(a).toContain('--fork-session');
  });
  it('no fork flag without fork; model passed', () => {
    const a = buildArgs({ prompt: 'x', tools: 'none', resume: 'abc', model: 'opus' });
    expect(a).not.toContain('--fork-session');
    expect(a[a.indexOf('--model') + 1]).toBe('opus');
  });
  it('appendSystemPrompt passed through', () => {
    const a = buildArgs({ prompt: 'x', tools: 'none', appendSystemPrompt: 'be brief' });
    expect(a[a.indexOf('--append-system-prompt') + 1]).toBe('be brief');
  });
});

describe('buildArgs with code folders', () => {
  const SECRETS = ['**/.env*', '**/*.pem', '**/*.key', '**/id_rsa*', '**/id_ed25519*', '**/.ssh/**', '**/.aws/**', '**/.netrc', '**/*credentials*',
    '**/.npmrc', '**/.pypirc', '**/.git/config', '**/*.p12', '**/*.pfx', '**/.pgpass', '**/*.tfstate*'];
  const SHELL_STARTUP = ['Edit(**/.zshrc)', 'Edit(**/.zprofile)', 'Edit(**/.bash*)', 'Edit(**/.profile)', 'Edit(**/Library/LaunchAgents/**)'];
  const settings = (a: string[]) => JSON.parse(a[a.indexOf('--settings') + 1]);
  const BASE = ['-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--strict-mcp-config', '--setting-sources', ''];
  /** The values that follow --allowedTools, up to the next flag. */
  const allowed = (a: string[]) => {
    const i = a.indexOf('--allowedTools');
    const out: string[] = [];
    for (let j = i + 1; j < a.length && !a[j].startsWith('--'); j++) out.push(...a[j].split(','));
    return out;
  };
  const BARE = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'MultiEdit', 'NotebookEdit'];

  it('readDirs → path-scoped Read/Grep/Glob, --add-dir, Read deny rules; nothing bare', () => {
    const a = buildArgs({ prompt: 'x', tools: 'web', readDirs: ['/a/b'] });
    expect(a).toEqual([
      ...BASE,
      '--tools', 'WebSearch', 'WebFetch', 'Read', 'Grep', 'Glob',
      '--allowedTools', 'WebSearch,WebFetch', 'Read(//a/b/**)', 'Grep(//a/b/**)', 'Glob(//a/b/**)',
      '--add-dir', '/a/b',
      '--settings', JSON.stringify({ permissions: { deny: SECRETS.map((p) => `Read(${p})`), blockReadsOutsideWorkingDirectories: true } }),
    ]);
    for (const t of BARE) expect(allowed(a)).not.toContain(t);
    expect(a.join(' ')).not.toMatch(/Bash|Edit|Write/);
  });

  it('writeDirs (a subset) → Edit Write tools, Edit(/<p>/**) only for that folder, Edit denies incl. .git', () => {
    const a = buildArgs({ prompt: 'x', tools: 'web', readDirs: ['/a/b', '/c d'], writeDirs: ['/c d', '/not/attached'] });
    const t = a.indexOf('--tools');
    expect(a.slice(t, t + 8)).toEqual(['--tools', 'WebSearch', 'WebFetch', 'Read', 'Grep', 'Glob', 'Edit', 'Write']);
    expect(allowed(a)).toEqual([
      'WebSearch', 'WebFetch',
      'Read(//a/b/**)', 'Grep(//a/b/**)', 'Glob(//a/b/**)',
      'Read(//c d/**)', 'Grep(//c d/**)', 'Glob(//c d/**)', 'Edit(//c d/**)',
    ]);
    for (const x of BARE) expect(allowed(a)).not.toContain(x);
    expect(a.join(' ')).not.toContain('Write(');
    expect(a.join(' ')).not.toContain('/not/attached');
    expect(a).not.toContain('Bash');
    const dirs = a.flatMap((x, i) => (x === '--add-dir' ? [a[i + 1]] : []));
    expect(dirs).toEqual(['/a/b', '/c d']);
    const deny = settings(a).permissions.deny;
    expect(deny).toEqual([
      ...SECRETS.map((p) => `Read(${p})`), ...SECRETS.map((p) => `Edit(${p})`), 'Edit(**/.git/**)', ...SHELL_STARTUP,
      'Edit(//a/b/**)',
    ]);
    expect(settings(a).permissions.blockReadsOutsideWorkingDirectories).toBe(true);
  });

  it('a read-only folder nested in an editable one gets an Edit deny (deny beats allow)', () => {
    const a = buildArgs({ prompt: 'x', tools: 'web', readDirs: ['/proj', '/proj/sub', '/other'], writeDirs: ['/proj'] });
    expect(allowed(a)).toContain('Edit(//proj/**)');
    expect(allowed(a)).not.toContain('Edit(//proj/sub/**)');
    const deny: string[] = settings(a).permissions.deny;
    expect(deny).toContain('Edit(//proj/sub/**)');
    expect(deny).toContain('Edit(//other/**)');
    expect(deny).not.toContain('Edit(//proj/**)');
  });

  it('a read-only folder that contains an editable one is not denied (that would block the editable one)', () => {
    const a = buildArgs({ prompt: 'x', tools: 'web', readDirs: ['/proj', '/proj/sub'], writeDirs: ['/proj/sub'] });
    expect(allowed(a)).toContain('Edit(//proj/sub/**)');
    expect(allowed(a)).not.toContain('Edit(//proj/**)');
    const deny: string[] = settings(a).permissions.deny;
    expect(deny).not.toContain('Edit(//proj/**)');
    expect(deny).not.toContain('Edit(//proj/sub/**)');
  });

  it('read-only runs get no Edit denies at all', () => {
    const a = buildArgs({ prompt: 'x', tools: 'web', readDirs: ['/proj', '/proj/sub'] });
    expect(settings(a).permissions.deny.some((d: string) => d.startsWith('Edit('))).toBe(false);
  });

  it('no readDirs (or empty) → the old args, unchanged', () => {
    const old = buildArgs({ prompt: 'x', tools: 'web', model: 'opus' });
    expect(buildArgs({ prompt: 'x', tools: 'web', model: 'opus', readDirs: [] })).toEqual(old);
    expect(buildArgs({ prompt: 'x', tools: 'web', model: 'opus', readDirs: [], writeDirs: ['/a'] })).toEqual(old);
    expect(old).toEqual([...BASE, '--tools', 'WebSearch', 'WebFetch', '--allowedTools', 'WebSearch,WebFetch', '--model', 'opus']);
  });

  it("tools 'none' never reads folders", () => {
    expect(buildArgs({ prompt: 'x', tools: 'none', readDirs: ['/a'], writeDirs: ['/a'] }))
      .toEqual(buildArgs({ prompt: 'x', tools: 'none' }));
  });
});

describe('isSecretPath', () => {
  it('matches the secret patterns at any depth', () => {
    for (const p of ['/a/.env', '/a/b/.env.local', '/k.pem', '/x/y/server.key', '/h/.ssh/id_rsa', '/h/id_ed25519.pub',
      '/h/.aws/credentials', '/h/.aws/config', '/h/.netrc', '/p/my-credentials.json', '/h/.npmrc', '/h/.pypirc',
      '/r/.git/config', '/c.p12', '/c.pfx', '/h/.pgpass', '/t/terraform.tfstate', '/t/terraform.tfstate.backup'])
      expect(isSecretPath(p), p).toBe(true);
  });
  it('a folder whose contents are all secret counts too', () => {
    expect(isSecretPath('/h/.ssh')).toBe(true);
    expect(isSecretPath('/h/.aws/')).toBe(true);
  });
  it('leaves ordinary paths alone', () => {
    for (const p of ['/a/env.txt', '/a/b/main.py', '/h/Desktop/paper.pdf', '/r/.git/HEAD', '/r/.gitconfig', '/h/sshd', '/a/keys.md', '/h/.zshrc', '/a/notes.env.md'])
      expect(isSecretPath(p), p).toBe(false);
  });
});
