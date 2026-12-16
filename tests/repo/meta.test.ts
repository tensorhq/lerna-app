import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { githubApi, repoInfo, resolveCommit, RepoError, type GithubApi } from '@/lib/repo/meta';

const info = { description: 'd', language: 'TypeScript', default_branch: 'main', size: 100, private: false };
const fakeFetch = (table: Record<string, { status: number; json: unknown }>) => async (url: string) => {
  const hit = table[url.replace('https://api.github.com/', '')] ?? { status: 404, json: null };
  return { status: hit.status, json: async () => hit.json };
};
const apiWith = (json: unknown, status = 200): GithubApi => ({ authed: async () => false, ghPath: () => null, get: async () => ({ status, json }) });

describe('githubApi and repoInfo', () => {
  it('falls back when gh is not signed in', async () => {
    const api = githubApi({ ghPath: '/bin/gh', ghAuthed: async () => false, fetch: fakeFetch({ 'repos/a/b': { status: 200, json: info } }) });
    expect(await api.authed()).toBe(false);
    expect((await repoInfo(api, 'a', 'b')).defaultBranch).toBe('main');
  });
  it('uses gh api when signed in and maps HTTP 404 from stderr', async () => {
    const calls: string[][] = [];
    const api = githubApi({
      ghPath: '/bin/gh', ghAuthed: async () => true,
      runGh: async (_p, args) => {
        calls.push(args);
        return args.at(-1) === 'repos/a/b' ? { code: 0, stdout: JSON.stringify(info), stderr: '' } : { code: 1, stdout: '{}', stderr: 'gh: Not Found (HTTP 404)' };
      },
    });
    expect((await repoInfo(api, 'a', 'b')).language).toBe('TypeScript');
    expect(await api.authed()).toBe(true);
    expect(api.ghPath()).toBe('/bin/gh');
    expect(calls[0].slice(0, 1)).toEqual(['api']);
    await expect(repoInfo(api, 'a', 'gone')).rejects.toMatchObject({ code: 'not-found' });
  });
  it('private repo without gh says how to sign in', async () => {
    const api = githubApi({ ghPath: null, fetch: fakeFetch({}) });
    await expect(repoInfo(api, 'a', 'secret')).rejects.toMatchObject({ code: 'not-found', message: expect.stringContaining('gh auth login') });
    await expect(repoInfo(api, 'a', 'secret')).rejects.toMatchObject({ message: expect.stringContaining('on this Mac') });
  });
  it('refuses repos over 500 MB', async () => {
    await expect(repoInfo(apiWith({ ...info, size: 512001 }), 'a', 'b')).rejects.toMatchObject({ code: 'too-large', message: 'a/b is larger than 500 MB, too large to read in Lerna.' });
    expect((await repoInfo(apiWith({ ...info, size: 512000 }), 'a', 'b')).sizeKb).toBe(512000);
  });
  it('reports a network failure as offline', async () => {
    const api = githubApi({ ghPath: null, fetch: async () => { throw new Error('ENOTFOUND'); } });
    await expect(repoInfo(api, 'a', 'b')).rejects.toMatchObject({ code: 'offline' });
    await expect(repoInfo(api, 'a', 'b')).rejects.toBeInstanceOf(RepoError);
  });
  it('sends the Lerna user agent to the public API', async () => {
    let headers: Record<string, string> = {};
    const api = githubApi({ ghPath: null, fetch: async (_u, init) => { headers = init.headers; return { status: 200, json: async () => info }; } });
    await repoInfo(api, 'a', 'b');
    expect(headers['User-Agent']).toBe('Lerna');
  });
});

describe('gh_path setting', () => {
  it('a configured gh_path that exists wins over the login-shell lookup', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-gh-'));
    try {
      const gh = path.join(dir, 'gh');
      fs.writeFileSync(gh, '#!/bin/sh\n', { mode: 0o755 });
      expect(githubApi({ ghSetting: gh }).ghPath()).toBe(gh);
      // A setting that does not exist is ignored (falls back to the lookup).
      expect(githubApi({ ghSetting: path.join(dir, 'missing') }).ghPath()).not.toBe(path.join(dir, 'missing'));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('API paths', () => {
  it('encodes owner and repo', async () => {
    let path = '';
    await repoInfo({ authed: async () => false, ghPath: () => null, get: async (p) => { path = p; return { status: 200, json: info }; } }, 'a b', 'c/d').catch(() => {});
    expect(path).toBe('repos/a%20b/c%2Fd');
  });
});

describe('resolveCommit', () => {
  const SHA = 'a'.repeat(40);
  it('returns the sha, null for 404 and 422', async () => {
    expect(await resolveCommit(apiWith({ sha: SHA }), 'a', 'b', 'main')).toBe(SHA);
    expect(await resolveCommit(apiWith(null, 404), 'a', 'b', 'nope')).toBeNull();
    expect(await resolveCommit(apiWith(null, 422), 'a', 'b', 'nope')).toBeNull();
  });
  it('encodes the ref', async () => {
    let path = '';
    await resolveCommit({ authed: async () => false, ghPath: () => null, get: async (p) => { path = p; return { status: 200, json: { sha: SHA } }; } }, 'a', 'b', 'feature/x');
    expect(path).toBe('repos/a/b/commits/feature%2Fx');
  });
});
