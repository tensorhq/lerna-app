import { execFile } from 'node:child_process';
import os from 'node:os';
import { findBinary, GH_KNOWN, isExecutable, loginShellLookup } from '@/lib/claude/locate';
import { childEnv } from '@/lib/claude/runner';

export type RepoErrorCode = 'bad-ref' | 'not-found' | 'too-large' | 'bad-subpath' | 'no-gh' | 'offline' | 'failed';

export class RepoError extends Error {
  code: RepoErrorCode;
  constructor(code: RepoErrorCode, message: string) {
    super(message);
    this.name = 'RepoError';
    this.code = code;
  }
}

export type RepoInfo = { owner: string; repo: string; description: string; language: string | null; defaultBranch: string; sizeKb: number; private: boolean };

/** `authed()` resolves whether `gh` is found and signed in on this Mac (checked once). */
export type GithubApi = { get(path: string): Promise<{ status: number; json: unknown }>; authed(): Promise<boolean>; ghPath(): string | null };

export type GithubApiDeps = {
  /** undefined: look for gh; null: no gh. */
  ghPath?: string | null;
  /** The `gh_path` setting: wins over the login-shell lookup when it exists. */
  ghSetting?: string | null;
  ghAuthed?: (ghPath: string) => Promise<boolean>;
  runGh?: (ghPath: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  fetch?: (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>;
};

const MAX_KB = 500 * 1024;

function execGh(ghPath: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(/*turbopackIgnore: true*/ ghPath, args, { env: childEnv(), cwd: os.tmpdir(), timeout: 30_000, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout, stderr: stderr || (err && !stderr ? err.message : '') });
    });
  });
}

export function githubApi(deps: GithubApiDeps = {}): GithubApi {
  const runGh = deps.runGh ?? execGh;
  const doFetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const home = os.homedir();
  const ghPath = deps.ghPath !== undefined ? deps.ghPath
    : findBinary({ setting: deps.ghSetting ?? null, loginShellLookup: () => loginShellLookup('gh'), exists: isExecutable, home }, GH_KNOWN(home));
  const checkAuthed = deps.ghAuthed ?? (async (p: string) => (await runGh(p, ['auth', 'status'])).code === 0);
  let ready: Promise<boolean> | null = null;
  const settle = () => (ready ??= ghPath ? checkAuthed(ghPath).catch(() => false) : Promise.resolve(false));

  return {
    authed: settle,
    ghPath: () => ghPath,
    async get(path) {
      const authed = await settle();
      const p = path.replace(/^\/+/, '');
      if (ghPath && authed) {
        const r = await runGh(ghPath, ['api', '-H', 'Accept: application/vnd.github+json', p]);
        if (r.code === 0) return { status: 200, json: JSON.parse(r.stdout) };
        const m = /HTTP (\d{3})/.exec(r.stderr);
        if (!m) throw new Error(r.stderr.trim().split('\n')[0] || 'gh api failed');
        return { status: Number(m[1]), json: null };
      }
      const res = await doFetch(`https://api.github.com/${p}`, { headers: { 'User-Agent': 'Lerna', Accept: 'application/vnd.github+json' } });
      return { status: res.status, json: res.status === 200 ? await res.json() : null };
    },
  };
}

async function call(api: GithubApi, path: string) {
  try {
    return await api.get(path);
  } catch {
    throw new RepoError('offline', "Couldn't reach GitHub. Check the connection and try again.");
  }
}

export async function repoInfo(api: GithubApi, owner: string, repo: string): Promise<RepoInfo> {
  const r = await call(api, `repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  if (r.status === 404) {
    throw new RepoError('not-found', `GitHub has no repo ${owner}/${repo}, or you don't have access. For a private repo, install the GitHub CLI and run \`gh auth login\` on this Mac.`);
  }
  const j = r.json as Record<string, unknown> | null;
  if (r.status !== 200 || !j) throw new RepoError('failed', `GitHub answered ${r.status} for ${owner}/${repo}. Try again in a little while.`);
  const sizeKb = Number(j.size) || 0;
  if (sizeKb > MAX_KB) throw new RepoError('too-large', `${owner}/${repo} is larger than 500 MB, too large to read in Lerna.`);
  return {
    owner, repo,
    description: typeof j.description === 'string' ? j.description : '',
    language: typeof j.language === 'string' ? j.language : null,
    defaultBranch: typeof j.default_branch === 'string' ? j.default_branch : 'main',
    sizeKb,
    private: j.private === true,
  };
}

/** The full commit SHA a ref (branch, tag or SHA) points at, or null if GitHub doesn't know it. */
export async function resolveCommit(api: GithubApi, owner: string, repo: string, ref: string): Promise<string | null> {
  const r = await call(api, `repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`);
  if (r.status === 404 || r.status === 422) return null;
  const sha = (r.json as { sha?: unknown } | null)?.sha;
  if (r.status !== 200 || typeof sha !== 'string') throw new RepoError('failed', `GitHub answered ${r.status} for ${owner}/${repo}@${ref}.`);
  return sha;
}
