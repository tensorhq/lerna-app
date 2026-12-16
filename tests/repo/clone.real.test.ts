import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cloneRepo } from '@/lib/repo/clone';
import { localHost } from '@/lib/repo/host';
import { githubApi, resolveCommit, repoInfo } from '@/lib/repo/meta';

const real = process.env.LERNA_REAL_GIT === '1';

describe.skipIf(!real)('real clone (LERNA_REAL_GIT=1)', () => {
  let tmp: string;
  let prev: string | undefined;
  beforeAll(() => {
    prev = process.env.LERNA_HOME;
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-real-git-'));
    process.env.LERNA_HOME = tmp;
  });
  afterAll(() => {
    if (prev === undefined) delete process.env.LERNA_HOME; else process.env.LERNA_HOME = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('clones octocat/Hello-World at its default branch commit', async () => {
    const api = githubApi({ ghPath: null });
    const info = await repoInfo(api, 'octocat', 'Hello-World');
    const sha = (await resolveCommit(api, 'octocat', 'Hello-World', info.defaultBranch))!;
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    const h = localHost();
    const r = await cloneRepo(h, { owner: 'octocat', repo: 'Hello-World', ref: info.defaultBranch, sha, useGh: false });
    expect(r.files).toContain('README');
    expect(r.dir).toBe(path.join(tmp, 'repos', `octocat__Hello-World@${sha.slice(0, 12)}`));
    expect((await h.readFile(path.join(r.dir, 'README'), 1000))?.length).toBeGreaterThan(0);
  }, 120_000);
});
