import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGitHubContext, getOctokit, GitHubRequestError } from './github';

describe('createGitHubContext', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reads environment variables and lazily loads GITHUB_EVENT_PATH', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gh-ctx-'));

    try {
      const eventPath = join(dir, 'event.json');
      await writeFile(
        eventPath,
        JSON.stringify({
          pull_request: { number: 7 },
          repository: { name: 'actions', owner: { login: 'monochange' } },
        }),
      );

      vi.stubEnv('GITHUB_EVENT_NAME', 'pull_request');
      vi.stubEnv('GITHUB_SHA', 'abc123');
      vi.stubEnv('GITHUB_REF', 'refs/heads/main');
      vi.stubEnv('GITHUB_ACTOR', 'octocat');
      vi.stubEnv('GITHUB_RUN_ID', '99');
      vi.stubEnv('GITHUB_REPOSITORY', 'monochange/actions');
      vi.stubEnv('GITHUB_EVENT_PATH', eventPath);

      const ctx = createGitHubContext();

      expect(ctx.eventName).toBe('pull_request');
      expect(ctx.sha).toBe('abc123');
      expect(ctx.ref).toBe('refs/heads/main');
      expect(ctx.actor).toBe('octocat');
      expect(ctx.runId).toBe(99);
      expect(ctx.repo).toEqual({ owner: 'monochange', repo: 'actions' });
      expect(ctx.payload.pull_request?.number).toBe(7);
      // Cached on repeated reads.
      expect(ctx.payload.pull_request?.number).toBe(7);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it('falls back to event payload for repo and throws when missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gh-ctx-fallback-'));

    try {
      const eventPath = join(dir, 'event.json');
      await writeFile(
        eventPath,
        JSON.stringify({ repository: { name: 'repo-a', owner: { login: 'org-a' } } }),
      );

      vi.stubEnv('GITHUB_REPOSITORY', '');
      vi.stubEnv('GITHUB_EVENT_PATH', eventPath);

      const ctx = createGitHubContext();
      expect(ctx.repo).toEqual({ owner: 'org-a', repo: 'repo-a' });

      ctx.payload = {};
      expect(() => ctx.repo).toThrow(/GITHUB_REPOSITORY/);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it('returns an empty payload when GITHUB_EVENT_PATH is absent, missing, or non-object JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gh-ctx-nonobj-'));

    try {
      vi.stubEnv('GITHUB_EVENT_PATH', '');
      expect(createGitHubContext().payload).toEqual({});

      vi.stubEnv('GITHUB_EVENT_PATH', '/nonexistent/path/event.json');
      expect(createGitHubContext().payload).toEqual({});

      const arrayPath = join(dir, 'array.json');
      await writeFile(arrayPath, '[1, 2, 3]');
      vi.stubEnv('GITHUB_EVENT_PATH', arrayPath);
      expect(createGitHubContext().payload).toEqual({});
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it('uses defaults when env vars are unset and ignores malformed GITHUB_REPOSITORY', () => {
    vi.stubEnv('GITHUB_EVENT_NAME', undefined);
    vi.stubEnv('GITHUB_SHA', undefined);
    vi.stubEnv('GITHUB_REF', undefined);
    vi.stubEnv('GITHUB_ACTOR', undefined);
    vi.stubEnv('GITHUB_RUN_ID', undefined);
    vi.stubEnv('GITHUB_REPOSITORY', 'missing-slash');
    vi.stubEnv('GITHUB_EVENT_PATH', '');

    const ctx = createGitHubContext();
    expect(ctx.eventName).toBe('');
    expect(ctx.sha).toBe('');
    expect(ctx.ref).toBe('');
    expect(ctx.actor).toBe('');
    expect(Number.isNaN(ctx.runId)).toBe(true);
    expect(() => ctx.repo).toThrow(/GITHUB_REPOSITORY/);
  });
});

function requestUrl(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof input === 'string') {
    return input;
  }

  if (input instanceof URL) {
    return input.href;
  }

  return input.url;
}

describe('getOctokit', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('calls every supported REST endpoint with proper URLs, headers, and bodies', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>();
    fetchMock.mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.endsWith('/dispatches') || url.includes('/issues/comments/99')) {
        return new Response(null, { status: 204 });
      }

      if (url.endsWith('/issues/42/comments')) {
        return new Response('', { status: 200 });
      }

      return Response.json({ ok: true });
    });

    const octokit = getOctokit('secret-token', {
      baseUrl: 'https://api.example.test/',
      request: { fetch: fetchMock },
    });

    await octokit.rest.pulls.get({ owner: 'acme', pull_number: 42, repo: 'widgets' });
    await octokit.rest.pulls.list({
      base: 'main',
      head: 'acme:release/next',
      owner: 'acme',
      per_page: 1,
      repo: 'widgets',
      state: 'open',
    });
    await octokit.rest.checks.listForRef({
      owner: 'acme',
      page: 2,
      per_page: 100,
      ref: 'sha123',
      repo: 'widgets',
    });
    await octokit.rest.repos.getCombinedStatusForRef({
      owner: 'acme',
      page: 1,
      per_page: 100,
      ref: 'sha123',
      repo: 'widgets',
    });
    await octokit.rest.repos.getCollaboratorPermissionLevel({
      owner: 'acme',
      repo: 'widgets',
      username: 'alice',
    });
    await octokit.rest.actions.createWorkflowDispatch({
      owner: 'acme',
      ref: 'main',
      repo: 'widgets',
      workflow_id: 'release.yml',
    });
    await octokit.rest.actions.createWorkflowDispatch({
      inputs: { dry_run: 'true' },
      owner: 'acme',
      ref: 'main',
      repo: 'widgets',
      workflow_id: 'release.yml',
    });
    await octokit.rest.issues.listComments({
      issue_number: 42,
      owner: 'acme',
      per_page: 100,
      repo: 'widgets',
    });
    await octokit.rest.issues.listComments({
      issue_number: 42,
      owner: 'acme',
      repo: 'widgets',
    });
    await octokit.rest.issues.createComment({
      body: 'hello',
      issue_number: 42,
      owner: 'acme',
      repo: 'widgets',
    });
    await octokit.rest.issues.updateComment({
      body: 'updated',
      comment_id: 55,
      owner: 'acme',
      repo: 'widgets',
    });
    await octokit.rest.issues.deleteComment({
      comment_id: 99,
      owner: 'acme',
      repo: 'widgets',
    });
    await octokit.rest.git.getRef({
      owner: 'acme',
      ref: 'heads/release/next',
      repo: 'widgets',
    });
    await octokit.rest.git.getCommit({
      commit_sha: 'deadbeef',
      owner: 'acme',
      repo: 'widgets',
    });

    const urls = fetchMock.mock.calls.map(([url]) => requestUrl(url));
    expect(urls).toEqual([
      'https://api.example.test/repos/acme/widgets/pulls/42',
      'https://api.example.test/repos/acme/widgets/pulls?base=main&head=acme%3Arelease%2Fnext&per_page=1&state=open',
      'https://api.example.test/repos/acme/widgets/commits/sha123/check-runs?per_page=100&page=2',
      'https://api.example.test/repos/acme/widgets/commits/sha123/status?per_page=100&page=1',
      'https://api.example.test/repos/acme/widgets/collaborators/alice/permission',
      'https://api.example.test/repos/acme/widgets/actions/workflows/release.yml/dispatches',
      'https://api.example.test/repos/acme/widgets/actions/workflows/release.yml/dispatches',
      'https://api.example.test/repos/acme/widgets/issues/42/comments?per_page=100',
      'https://api.example.test/repos/acme/widgets/issues/42/comments',
      'https://api.example.test/repos/acme/widgets/issues/42/comments',
      'https://api.example.test/repos/acme/widgets/issues/comments/55',
      'https://api.example.test/repos/acme/widgets/issues/comments/99',
      'https://api.example.test/repos/acme/widgets/git/ref/heads/release/next',
      'https://api.example.test/repos/acme/widgets/git/commits/deadbeef',
    ]);

    const firstInit = fetchMock.mock.calls[0]?.[1];
    expect(firstInit?.headers).toMatchObject({
      accept: 'application/vnd.github+json',
      authorization: 'Bearer secret-token',
    });

    // Default global fetch + GITHUB_API_URL fallback + default api.github.com fallback
    const globalFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => Response.json({ ok: 1 }));
    vi.stubGlobal('fetch', globalFetch);
    vi.stubEnv('GITHUB_API_URL', 'https://enterprise.example/api/v3/');
    await getOctokit('t1').rest.pulls.get({ owner: 'a', pull_number: 1, repo: 'b' });
    expect(requestUrl(globalFetch.mock.calls[0]?.[0] ?? '')).toBe(
      'https://enterprise.example/api/v3/repos/a/b/pulls/1',
    );

    vi.stubEnv('GITHUB_API_URL', undefined);
    await getOctokit('t2').rest.pulls.get({ owner: 'a', pull_number: 2, repo: 'b' });
    expect(requestUrl(globalFetch.mock.calls[1]?.[0] ?? '')).toBe(
      'https://api.github.com/repos/a/b/pulls/2',
    );
  });

  it('throws GitHubRequestError with parsed message on error responses', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ message: 'Not Found' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ message: '' }, { status: 422 }))
      .mockResolvedValueOnce(new Response('plain failure', { status: 502 }))
      .mockResolvedValueOnce(
        new Response('', { status: 500, statusText: 'Internal Server Error' }),
      );

    const octokit = getOctokit('token', { request: { fetch: fetchMock } });

    await expect(
      octokit.rest.pulls.get({ owner: 'acme', pull_number: 1, repo: 'widgets' }),
    ).rejects.toThrow(new GitHubRequestError('Not Found', 404));

    await expect(
      octokit.rest.pulls.get({ owner: 'acme', pull_number: 2, repo: 'widgets' }),
    ).rejects.toThrow('{"message":""}');

    await expect(
      octokit.rest.pulls.get({ owner: 'acme', pull_number: 3, repo: 'widgets' }),
    ).rejects.toThrow('plain failure');

    await expect(
      octokit.rest.pulls.get({ owner: 'acme', pull_number: 4, repo: 'widgets' }),
    ).rejects.toThrow('HTTP 500 Internal Server Error');
  });
});
