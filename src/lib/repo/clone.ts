import crypto from 'node:crypto';
import { shellQuote } from '@/lib/claude/transport';
import { RepoError } from './meta';
import { parseGithubRef, repoId } from './github';
import type { RepoHost, RunResult } from './host';

const CLONE_TIMEOUT_MS = 5 * 60_000;
const STEP_TIMEOUT_MS = 60_000;

/** Nothing from the repo may execute: no hooks, no LFS filters, no prompts. Symlinks check out as small text files. */
const SAFE_ENV: Record<string, string> = {
  GIT_LFS_SKIP_SMUDGE: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: '/dev/null',
  GIT_CONFIG_KEY_1: 'core.symlinks',
  GIT_CONFIG_VALUE_1: 'false',
};

/** git options that let it ask a signed-in gh for the token (the absolute path: a Dock-launched app has no PATH). */
const ghHelper = (gh: string) => ['-c', 'credential.helper=', '-c', `credential.helper=!${shellQuote(gh)} auth git-credential`];

const isShaRef = (ref: string) => /^[0-9a-f]{7,40}$/i.test(ref);
const firstLine = (s: string) => s.trim().split('\n').find((l) => l.trim())?.slice(0, 300) ?? '';

export async function cloneRepo(
  h: RepoHost,
  args: { owner: string; repo: string; ref: string | null; sha: string; useGh: boolean; ghPath?: string | null },
): Promise<{ dir: string; files: string[] }> {
  const { owner, repo, ref, sha, useGh } = args;
  // Locally the absolute path found at startup; on the server gh comes from its login shell's PATH.
  const auth = useGh ? ghHelper(args.ghPath ?? 'gh') : [];
  const name = `${owner}/${repo}`;
  if (!parseGithubRef(name, { bare: true }) || !/^[0-9a-f]{40}$/i.test(sha) || (ref !== null && (ref.startsWith('-') || /[\0\n\r]/.test(ref)))) {
    throw new RepoError('bad-ref', `That isn't a repo or ref Lerna can read: ${name}${ref ? `@${ref}` : ''}`);
  }
  if (useGh && h.machine === 'local' && !args.ghPath) throw new RepoError('failed', `Couldn't clone ${name}: the GitHub CLI's location isn't known on this Mac.`);
  const root = await h.root();
  const tmp = `${root}/.tmp-${crypto.randomBytes(6).toString('hex')}`;
  const finalDir = `${root}/${repoId(owner, repo, sha)}`;
  const failed = (msg: string) => new RepoError('failed', `Couldn't clone ${name}: ${msg}`);

  try {
    const byHash = ref !== null && isShaRef(ref);
    const git = ['--depth', '1', '--no-recurse-submodules', ...(byHash ? ['--no-checkout'] : ref ? [`--branch=${ref}`] : [])];
    const cloneArgv = ['git', ...auth, 'clone', ...git, '--', `https://github.com/${name}.git`, tmp];
    const c = await h.run(cloneArgv, { env: SAFE_ENV, timeoutMs: CLONE_TIMEOUT_MS });
    if (c.code !== 0) throw cloneError(h, c, name);

    const head = async () => {
      const r = await h.run(['git', 'rev-parse', 'HEAD'], { cwd: tmp, env: SAFE_ENV, timeoutMs: STEP_TIMEOUT_MS });
      return r.code === 0 ? r.stdout.trim() : '';
    };
    if (byHash || (await head()) !== sha) {
      // A SHA (or a branch that moved since it was resolved): fetch that commit alone.
      const f = await h.run(['git', ...auth, 'fetch', '--depth', '1', 'origin', sha], { cwd: tmp, env: SAFE_ENV, timeoutMs: CLONE_TIMEOUT_MS });
      if (f.code !== 0) throw cloneError(h, f, name);
      const co = await h.run(['git', 'checkout', '-q', '--detach', sha], { cwd: tmp, env: SAFE_ENV, timeoutMs: STEP_TIMEOUT_MS });
      if (co.code !== 0) throw failed(firstLine(co.stderr) || 'checkout failed');
    }
    if ((await head()) !== sha) throw failed(`the clone isn't at commit ${sha.slice(0, 12)}`);

    const ls = await h.run(['git', 'ls-files', '-z'], { cwd: tmp, env: SAFE_ENV, timeoutMs: STEP_TIMEOUT_MS });
    if (ls.code !== 0) throw failed(firstLine(ls.stderr) || 'listing files failed');
    const files = ls.stdout.split('\0').filter(Boolean);

    if ((await h.run(['test', '-d', finalDir])).code === 0) {
      await h.run(['rm', '-rf', tmp]); // already cloned: reuse it
    } else {
      const mv = await h.run(['mv', tmp, finalDir]);
      if (mv.code !== 0) throw failed(firstLine(mv.stderr) || 'moving the clone into place failed');
    }
    return { dir: finalDir, files };
  } catch (e) {
    await h.run(['rm', '-rf', tmp]).catch(() => {});
    throw e;
  }
}

function cloneError(h: RepoHost, r: RunResult, name: string): RepoError {
  const text = r.stderr;
  if (h.machine !== 'local') {
    const authish = /could not read Username|terminal prompts disabled|Authentication failed|Repository not found|gh auth login|gh: (command )?not found/i.test(text);
    if (authish) {
      return new RepoError('no-gh', `Couldn't clone ${name} on the server. For a private repo, install the GitHub CLI and run \`gh auth login\` on the server.`);
    }
  }
  return new RepoError('failed', `Couldn't clone ${name}: ${firstLine(text) || `exit ${r.code}`}`);
}
