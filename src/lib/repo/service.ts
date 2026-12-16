import type { Repo } from '@/lib/types';
import { cloneRepo } from './clone';
import { parseGithubRef, repoId, splitTail } from './github';
import type { RepoHost } from './host';
import { repoImageType } from './images';
import { readIndex, writeIndex } from './index';
import { repoInfo, resolveCommit, RepoError, type GithubApi } from './meta';

export const MAX_FILE_BYTES = 1_048_576;
/** The largest image a README may show from the clone. */
export const MAX_IMAGE_BYTES = 5 * 1_048_576;
const NUL_WINDOW = 8192;

type Deps = {
  db: { getRepo(id: string, machine: string): Repo | null; putRepo(r: Repo): void };
  api: GithubApi;
  /** The host for the machine Claude runs on now. */
  host: () => RepoHost;
  clone?: typeof cloneRepo;
  now?: () => number;
};

export type RepoFile = { text: string } | { notShown: true };

export function createRepoService(deps: Deps) {
  const { db, api } = deps;
  const clone = deps.clone ?? cloneRepo;
  const now = deps.now ?? Date.now;
  const inflight = new Map<string, Promise<{ dir: string; files: string[]; stored: Repo | null }>>();

  async function ghOn(h: RepoHost): Promise<boolean> {
    if (h.machine === 'local') return api.authed();
    // On a server, the server's own gh decides, not this Mac's.
    const r = await h.run(['sh', '-c', 'command -v gh >/dev/null && gh auth status >/dev/null 2>&1']).catch(() => null);
    return r?.code === 0;
  }

  /** The stored clone if its file list is still here, else one clone (concurrent callers share it). */
  async function ensure(h: RepoHost, info: { owner: string; repo: string }, ref: string | null, sha: string): Promise<{ dir: string; files: string[]; stored: Repo | null }> {
    const id = repoId(info.owner, info.repo, sha);
    const files = readIndex(id, h.machine);
    const stored = db.getRepo(id, h.machine);
    if (stored && files && (await h.run(['test', '-d', stored.dir]).catch(() => null))?.code === 0) return { dir: stored.dir, files, stored };
    const key = `${id}\0${h.machine}`;
    const running = inflight.get(key);
    if (running) return running;
    const p = (async () => {
      const r = await clone(h, { owner: info.owner, repo: info.repo, ref, sha, useGh: await ghOn(h), ghPath: h.machine === 'local' ? api.ghPath() : null });
      writeIndex(id, h.machine, r.files);
      return { ...r, stored };
    })();
    inflight.set(key, p);
    const done = () => { inflight.delete(key); };
    p.then(done, done);
    return p;
  }

  return {
    async get(input: string, opts?: { bare?: boolean }): Promise<Repo> {
      const parsed = parseGithubRef(input, opts);
      if (!parsed) throw new RepoError('bad-ref', "That doesn't look like a GitHub repo link.");
      const { owner, repo: name } = parsed;
      const info = await repoInfo(api, owner, name);

      let ref: string | null = null;
      let subpath = '';
      let sha: string | null;
      if (parsed.tail) {
        let segments: string[];
        try {
          segments = parsed.tail.split('/').filter(Boolean).map(decodeURIComponent);
        } catch {
          throw new RepoError('bad-ref', "That doesn't look like a GitHub repo link.");
        }
        if (segments.some((s) => s === '.' || s === '..' || /[\0\\]/.test(s))) throw new RepoError('bad-ref', "That doesn't look like a GitHub repo link.");
        const found = new Map<string, string>();
        const split = await splitTail(segments.join('/'), async (cand) => {
          const s = await resolveCommit(api, owner, name, cand);
          if (s) found.set(cand, s);
          return s !== null;
        });
        if (!split) throw new RepoError('not-found', `GitHub has no branch, tag or commit for that link in ${owner}/${name}.`);
        ({ ref, subpath } = split);
        sha = found.get(ref) ?? null;
      } else {
        sha = await resolveCommit(api, owner, name, info.defaultBranch);
      }
      if (!sha) throw new RepoError('not-found', `GitHub has no commit to read in ${owner}/${name}.`);

      const h = deps.host();
      const { dir, files, stored } = await ensure(h, info, ref, sha);
      if (subpath && !files.some((f) => f.startsWith(`${subpath}/`))) {
        throw new RepoError('bad-subpath', `There's no folder ${subpath} in ${owner}/${name} at ${ref ?? info.defaultBranch}.`);
      }
      // The stored row keeps the first ref and subpath as defaults; this request's own go on what is returned
      // (a lesson stores them with setLessonRepo).
      const row: Repo = {
        id: repoId(owner, name, sha), machine: h.machine, owner, name, ref, sha, subpath, dir,
        description: info.description, language: info.language, defaultBranch: info.defaultBranch,
        sizeKb: info.sizeKb, url: `https://github.com/${owner}/${name}`, clonedAt: now(),
      };
      db.putRepo(stored ? { ...stored, dir, clonedAt: stored.dir === dir ? stored.clonedAt : row.clonedAt } : row);
      return row;
    },

    /** The repo's file list on the current machine; null if unknown. */
    tree(id: string): { files: string[] } | null {
      const h = deps.host();
      const row = db.getRepo(id, h.machine);
      const files = row ? readIndex(id, h.machine) : null;
      return row && files ? { files } : null;
    },

    async readFile(id: string, path: string): Promise<RepoFile> {
      const h = deps.host();
      const row = db.getRepo(id, h.machine);
      const files = row ? readIndex(id, h.machine) : null;
      if (!row || !files || !files.includes(path)) throw new RepoError('bad-ref', "That file isn't in this repo.");
      const buf = await h.readFile(`${row.dir}/${path}`, MAX_FILE_BYTES);
      if (!buf) throw new RepoError('bad-ref', "That file isn't in this repo.");
      if (buf.length > MAX_FILE_BYTES || buf.subarray(0, NUL_WINDOW).includes(0)) return { notShown: true };
      return { text: buf.toString('utf8') };
    },

    /** An image in the repo (PNG, JPEG, GIF or WebP, at most MAX_IMAGE_BYTES), for a README shown formatted; null when it isn't one. */
    async readImage(id: string, path: string): Promise<{ type: string; bytes: Buffer } | null> {
      const type = repoImageType(path);
      const h = deps.host();
      const row = db.getRepo(id, h.machine);
      const files = row ? readIndex(id, h.machine) : null;
      if (!type || !row || !files || !files.includes(path)) return null;
      const buf = await h.readFile(`${row.dir}/${path}`, MAX_IMAGE_BYTES + 1);
      return buf && buf.length <= MAX_IMAGE_BYTES ? { type, bytes: buf } : null;
    },
  };
}
