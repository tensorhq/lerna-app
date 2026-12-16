// Pure helpers for GitHub links and repo ids. No node:* imports:
// the client imports parseGithubRef.

export type GithubRef = { owner: string; repo: string; tail: string | null }; // tail: everything after /tree/, unsplit

const OWNER_RE = /^[A-Za-z0-9-]{1,39}$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const HOST_RE = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)/i;

export function parseGithubRef(input: string, opts?: { bare?: boolean }): GithubRef | null {
  let s = (input ?? '').trim();
  if (!s) return null;
  s = s.split(/[?#]/)[0];

  const hosted = HOST_RE.test(s);
  if (hosted) s = s.replace(HOST_RE, '');
  else if (!opts?.bare) return null;

  const parts = s.replace(/\/+$/, '').split('/');
  if (parts.length < 2) return null;
  const [owner, rawRepo] = parts;
  const repo = rawRepo.replace(/\.git$/, '');
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') return null;

  if (parts.length === 2) return { owner, repo, tail: null };
  if (!hosted || parts[2] !== 'tree' || parts.length < 4) return null;
  return { owner, repo, tail: parts.slice(3).join('/') };
}

// Tries the longest prefix of the tail segments first; the rest is the subpath.
export async function splitTail(
  tail: string,
  isRef: (candidate: string) => Promise<boolean>,
): Promise<{ ref: string; subpath: string } | null> {
  const segments = tail.split('/').filter(Boolean);
  for (let n = segments.length; n >= 1; n--) {
    const ref = segments.slice(0, n).join('/');
    if (await isRef(ref)) return { ref, subpath: segments.slice(n).join('/') };
  }
  return null;
}

export function repoId(owner: string, repo: string, sha: string): string {
  return `${owner}__${repo}@${sha.slice(0, 12)}`;
}
