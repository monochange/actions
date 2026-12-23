import { existsSync, readFileSync } from 'node:fs';

export interface GitHubRepo {
  owner: string;
  repo: string;
}

export interface GitHubPayload {
  [key: string]: unknown;
  comment?: { body?: string; [key: string]: unknown };
  issue?: { number: number; pull_request?: unknown; [key: string]: unknown };
  pull_request?: {
    number: number;
    base?: { ref?: string; sha?: string; [key: string]: unknown };
    head?: { ref?: string; sha?: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  repository?: {
    name?: string;
    owner?: { login?: string; name?: string };
    [key: string]: unknown;
  };
}

export interface GitHubContext {
  payload: GitHubPayload;
  eventName: string;
  sha: string;
  ref: string;
  actor: string;
  runId: number;
  readonly repo: GitHubRepo;
}

export interface OctokitOptions {
  baseUrl?: string;
  request?: {
    fetch?: typeof globalThis.fetch;
  };
}

export interface GitHubPullRequest {
  number: number;
  html_url: string;
  state: string;
  mergeable: boolean | null;
  body?: string | null;
  base: {
    ref: string;
    repo: {
      clone_url: string;
      full_name: string;
    };
  };
  head: {
    ref: string;
    sha: string;
    repo: {
      clone_url: string;
      full_name: string;
    } | null;
  };
}

export interface GitHubPullSummary {
  number: number;
  html_url: string;
  state?: string;
  body?: string | null;
  base?: {
    ref: string;
    repo?: {
      full_name: string;
    };
  };
  head: {
    ref: string;
    repo?: {
      full_name: string;
    } | null;
  };
}

export interface GitHubCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  details_url?: string | null;
}

export interface GitHubCombinedStatus {
  state: string;
  total_count: number;
  statuses: {
    context: string;
    state: string;
    target_url: string | null;
  }[];
}

export interface GitHubCollaboratorPermission {
  permission: string;
  role_name: string;
}

export interface GitHubIssueComment {
  id: number;
  body?: string | null;
}

export interface GitHubGitRef {
  ref: string;
  object: {
    sha: string;
    type: string;
  };
}

export interface GitHubGitCommit {
  sha: string;
  verification: {
    verified: boolean;
    reason: string;
  };
}

export interface GitHubClient {
  rest: {
    actions: {
      createWorkflowDispatch(params: {
        owner: string;
        repo: string;
        workflow_id: string | number;
        ref: string;
        inputs?: Record<string, string>;
      }): Promise<{ data: undefined }>;
    };
    checks: {
      listForRef(params: {
        owner: string;
        repo: string;
        ref: string;
        per_page?: number;
        page?: number;
      }): Promise<{ data: { check_runs: GitHubCheckRun[] } }>;
    };
    git: {
      getCommit(params: {
        owner: string;
        repo: string;
        commit_sha: string;
      }): Promise<{ data: GitHubGitCommit }>;
      getRef(params: { owner: string; repo: string; ref: string }): Promise<{ data: GitHubGitRef }>;
    };
    issues: {
      createComment(params: {
        owner: string;
        repo: string;
        issue_number: number;
        body: string;
      }): Promise<{ data: GitHubIssueComment }>;
      deleteComment(params: {
        owner: string;
        repo: string;
        comment_id: number;
      }): Promise<{ data: undefined }>;
      listComments(params: {
        owner: string;
        repo: string;
        issue_number: number;
        per_page?: number;
        page?: number;
      }): Promise<{ data: GitHubIssueComment[] }>;
      updateComment(params: {
        owner: string;
        repo: string;
        comment_id: number;
        body: string;
      }): Promise<{ data: GitHubIssueComment }>;
    };
    pulls: {
      get(params: {
        owner: string;
        repo: string;
        pull_number: number;
      }): Promise<{ data: GitHubPullRequest }>;
      list(params: {
        owner: string;
        repo: string;
        state?: 'open' | 'closed' | 'all';
        base?: string;
        head?: string;
        per_page?: number;
        page?: number;
      }): Promise<{ data: GitHubPullSummary[] }>;
    };
    repos: {
      getCollaboratorPermissionLevel(params: {
        owner: string;
        repo: string;
        username: string;
      }): Promise<{ data: GitHubCollaboratorPermission }>;
      getCombinedStatusForRef(params: {
        owner: string;
        repo: string;
        ref: string;
        per_page?: number;
        page?: number;
      }): Promise<{ data: GitHubCombinedStatus }>;
    };
  };
}

export class GitHubRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubRequestError';
    this.status = status;
  }
}

/**
 * Lazily reads GitHub Actions context from environment variables and only loads
 * `GITHUB_EVENT_PATH` on first `.payload` access so actions that never inspect
 * the webhook payload pay zero filesystem or JSON-parsing cost at startup.
 */
export function createGitHubContext(): GitHubContext {
  let cachedEventPath: string | undefined;
  let cachedPayload: GitHubPayload | undefined;
  let explicitPayload: GitHubPayload | undefined;

  const loadPayload = (): GitHubPayload => {
    if (explicitPayload !== undefined) {
      return explicitPayload;
    }

    const eventPath = process.env.GITHUB_EVENT_PATH;

    if (!eventPath) {
      return {};
    }

    if (cachedPayload !== undefined && cachedEventPath === eventPath) {
      return cachedPayload;
    }

    if (!existsSync(eventPath)) {
      return {};
    }

    const parsed: unknown = JSON.parse(readFileSync(eventPath, 'utf8'));
    cachedEventPath = eventPath;
    cachedPayload =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as GitHubPayload)
        : {};

    return cachedPayload;
  };

  return {
    get payload(): GitHubPayload {
      return loadPayload();
    },
    set payload(value: GitHubPayload) {
      explicitPayload = value;
    },
    get eventName(): string {
      return process.env.GITHUB_EVENT_NAME ?? '';
    },
    get sha(): string {
      return process.env.GITHUB_SHA ?? '';
    },
    get ref(): string {
      return process.env.GITHUB_REF ?? '';
    },
    get actor(): string {
      return process.env.GITHUB_ACTOR ?? '';
    },
    get runId(): number {
      return Number.parseInt(process.env.GITHUB_RUN_ID ?? '', 10);
    },
    get repo(): GitHubRepo {
      const repository = process.env.GITHUB_REPOSITORY;

      if (repository) {
        const [owner, repo] = repository.split('/');

        if (owner && repo) {
          return { owner, repo };
        }
      }

      const payloadRepo = loadPayload().repository;
      const owner = payloadRepo?.owner?.login;
      const repo = payloadRepo?.name;

      if (owner && repo) {
        return { owner, repo };
      }

      throw new Error(
        "context.repo requires a GITHUB_REPOSITORY environment variable like 'owner/repo'",
      );
    },
  };
}

export const context: GitHubContext = createGitHubContext();

function encodeSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

function encodePath(value: string): string {
  return value.split('/').map(encodeURIComponent).join('/');
}

function buildUrl(
  baseUrl: string,
  path: string,
  query?: Record<string, string | number | undefined>,
): string {
  if (!query) {
    return `${baseUrl}${path}`;
  }

  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }

  const serialized = params.toString();

  return serialized ? `${baseUrl}${path}?${serialized}` : `${baseUrl}${path}`;
}

async function extractErrorMessage(response: Response): Promise<string> {
  const text = await response.text();

  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);

      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'message' in parsed &&
        typeof parsed.message === 'string' &&
        parsed.message
      ) {
        return parsed.message;
      }
    } catch {
      // Fall through to plain response text or status.
    }

    return text;
  }

  return `GitHub API request failed with HTTP ${response.status} ${response.statusText}`.trim();
}

/** Lightweight native-`fetch` GitHub REST client implementing only the endpoints actions use. */
export function getOctokit(token: string, options?: OctokitOptions): GitHubClient {
  const fetchImpl = options?.request?.fetch ?? globalThis.fetch;
  const baseUrl = (
    options?.baseUrl ??
    process.env.GITHUB_API_URL ??
    'https://api.github.com'
  ).replace(/\/+$/u, '');

  const request = async (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    requestOptions?: {
      query?: Record<string, string | number | undefined>;
      body?: unknown;
    },
  ): Promise<{ data: unknown }> => {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'monochange-actions',
      'x-github-api-version': '2022-11-28',
    };

    const init: RequestInit = { method, headers };

    if (requestOptions?.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(requestOptions.body);
    }

    const url = buildUrl(baseUrl, path, requestOptions?.query);
    const response = await fetchImpl(url, init);

    if (!response.ok) {
      throw new GitHubRequestError(await extractErrorMessage(response), response.status);
    }

    if (response.status === 204) {
      return { data: undefined };
    }

    const text = await response.text();

    if (!text) {
      return { data: undefined };
    }

    return { data: JSON.parse(text) as unknown };
  };

  return {
    rest: {
      actions: {
        createWorkflowDispatch: async ({ owner, repo, workflow_id, ref, inputs }) => {
          await request(
            'POST',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/actions/workflows/${encodeSegment(workflow_id)}/dispatches`,
            { body: inputs ? { inputs, ref } : { ref } },
          );

          return { data: undefined };
        },
      },
      checks: {
        listForRef: async ({ owner, repo, ref, per_page, page }) =>
          (await request(
            'GET',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/commits/${encodePath(ref)}/check-runs`,
            { query: { per_page, page } },
          )) as { data: { check_runs: GitHubCheckRun[] } },
      },
      git: {
        getCommit: async ({ owner, repo, commit_sha }) =>
          (await request(
            'GET',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/git/commits/${encodeSegment(commit_sha)}`,
          )) as { data: GitHubGitCommit },
        getRef: async ({ owner, repo, ref }) =>
          (await request(
            'GET',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/git/ref/${encodePath(ref)}`,
          )) as { data: GitHubGitRef },
      },
      issues: {
        createComment: async ({ owner, repo, issue_number, body }) =>
          (await request(
            'POST',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/issues/${encodeSegment(issue_number)}/comments`,
            { body: { body } },
          )) as { data: GitHubIssueComment },
        deleteComment: async ({ owner, repo, comment_id }) => {
          await request(
            'DELETE',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/issues/comments/${encodeSegment(comment_id)}`,
          );

          return { data: undefined };
        },
        listComments: async ({ owner, repo, issue_number, per_page, page }) =>
          (await request(
            'GET',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/issues/${encodeSegment(issue_number)}/comments`,
            { query: { per_page, page } },
          )) as { data: GitHubIssueComment[] },
        updateComment: async ({ owner, repo, comment_id, body }) =>
          (await request(
            'PATCH',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/issues/comments/${encodeSegment(comment_id)}`,
            { body: { body } },
          )) as { data: GitHubIssueComment },
      },
      pulls: {
        get: async ({ owner, repo, pull_number }) =>
          (await request(
            'GET',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/pulls/${encodeSegment(pull_number)}`,
          )) as { data: GitHubPullRequest },
        list: async ({ owner, repo, state, base, head, per_page, page }) =>
          (await request('GET', `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/pulls`, {
            query: { base, head, page, per_page, state },
          })) as { data: GitHubPullSummary[] },
      },
      repos: {
        getCollaboratorPermissionLevel: async ({ owner, repo, username }) =>
          (await request(
            'GET',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/collaborators/${encodeSegment(username)}/permission`,
          )) as { data: GitHubCollaboratorPermission },
        getCombinedStatusForRef: async ({ owner, repo, ref, per_page, page }) =>
          (await request(
            'GET',
            `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}/commits/${encodePath(ref)}/status`,
            { query: { per_page, page } },
          )) as { data: GitHubCombinedStatus },
      },
    },
  };
}
