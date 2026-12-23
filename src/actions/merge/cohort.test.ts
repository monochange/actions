import { execFile } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execute = promisify(execFile);
const bundle = resolve('dist/index.mjs');

type FixturePull = {
  number: number;
  state?: string;
  mergeable?: boolean | null;
  title?: string;
  labels?: { name: string }[];
  body?: string | null;
  baseRef: string;
  headRef: string;
  headRepoFullName?: string | null;
  headCloneUrl?: string;
  sha?: string;
};

let directory: string;
let remote: string;
let forkRemote: string;
let baseSha: string;
let apiUrl: string;
let server: ReturnType<typeof createServer>;
let openPullPages: FixturePull[][];
let pullsByNumber: Map<number, FixturePull>;
let checksBySha: Map<string, string>;
let requests: string[];
let dispatches: number;
let role: string;
let onPullGet: ((pullNumber: number, readCount: number, pr: FixturePull) => void) | undefined;
let pullGetCounts: Map<number, number>;

function rollingBody(payload: Record<string, unknown>): string {
  return `Release summary\n\n<!-- monochange:cohort-meta ${JSON.stringify(payload)} -->`;
}

function cutBody(payload: Record<string, unknown>): string {
  return `Cut summary\n\n<!-- monochange:cut-meta:start ${JSON.stringify(payload)} monochange:cut-meta:end -->`;
}

async function git(gitDir: string, args: string[], input?: string): Promise<string> {
  const child = execFile('git', ['--git-dir', gitDir, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });

  if (input !== undefined) {
    child.stdin?.end(input);
  }

  return new Promise((resolveResult, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr));
        return;
      }
      resolveResult(stdout.trim());
    });
  });
}

async function commit(options: {
  gitDir: string;
  file: string;
  content: string;
  parent?: string;
}): Promise<string> {
  const { gitDir, file, content, parent } = options;
  const blob = await git(gitDir, ['hash-object', '-w', '--stdin'], content);
  const tree = await git(gitDir, ['mktree'], `100644 blob ${blob}\t${file}\n`);
  const parents = parent ? `parent ${parent}\n` : '';

  return git(
    gitDir,
    ['hash-object', '-t', 'commit', '-w', '--stdin'],
    `tree ${tree}\n${parents}author Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\nFixture\n`,
  );
}

async function createFastForwardHead(options: {
  branch: string;
  baseRef?: string;
  file?: string;
  gitDir?: string;
}): Promise<string> {
  const targetDir = options.gitDir ?? remote;
  const baseRef = options.baseRef ?? 'main';
  const parentSha = await git(targetDir, ['rev-parse', `refs/heads/${baseRef}`]);
  const headSha = await commit({
    gitDir: targetDir,
    file: options.file ?? `${options.branch.replaceAll('/', '_')}.txt`,
    content: options.branch,
    parent: parentSha,
  });
  await git(targetDir, ['update-ref', `refs/heads/${options.branch}`, headSha]);
  checksBySha.set(headSha, 'success');

  return headSha;
}

function serializePull(pr: FixturePull) {
  const baseRepository = { clone_url: remote, full_name: 'example/project' };
  const headRepo =
    pr.headRepoFullName === null
      ? null
      : {
          clone_url: pr.headCloneUrl ?? remote,
          full_name: pr.headRepoFullName ?? 'example/project',
        };

  return {
    number: pr.number,
    state: pr.state ?? 'open',
    mergeable: pr.mergeable ?? true,
    title: pr.title ?? `Release #${pr.number}`,
    labels: pr.labels ?? [],
    body: pr.body ?? null,
    html_url: `https://github.com/example/project/pull/${pr.number}`,
    base: { ref: pr.baseRef, repo: baseRepository, sha: baseSha },
    head: { ref: pr.headRef, repo: headRepo, sha: pr.sha ?? baseSha },
  };
}

async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', apiUrl);
  const path = url.pathname;
  requests.push(`${request.method ?? 'GET'} ${path}${url.search}`);

  if (path.endsWith('/pulls')) {
    const page = Number.parseInt(url.searchParams.get('page') ?? '1', 10);
    const base = url.searchParams.get('base');
    const items = (openPullPages[page - 1] ?? [])
      .filter((pr) => !base || pr.baseRef === base)
      .map(serializePull);
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(items));
    return;
  }

  const pullMatch = /\/pulls\/(\d+)$/u.exec(path);

  if (pullMatch) {
    const pullNumber = Number.parseInt(pullMatch[1]!, 10);
    const pr = pullsByNumber.get(pullNumber);

    if (!pr) {
      response.writeHead(404).end();
      return;
    }

    const readCount = (pullGetCounts.get(pullNumber) ?? 0) + 1;
    pullGetCounts.set(pullNumber, readCount);
    onPullGet?.(pullNumber, readCount, pr);

    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify(serializePull(pr)));
    return;
  }

  if (path.endsWith('/check-runs')) {
    const sha = path.split('/').at(-2) ?? '';
    const state = checksBySha.get(sha);
    const data = {
      check_runs: state
        ? [
            {
              name: 'test',
              status: state === 'pending' ? 'queued' : 'completed',
              conclusion: state,
            },
          ]
        : [],
    };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    return;
  }

  if (path.endsWith('/status')) {
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ statuses: [], total_count: 0, state: 'pending' }));
    return;
  }

  if (path.endsWith('/permission')) {
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ role_name: role }));
    return;
  }

  if (path.endsWith('/dispatches')) {
    dispatches += 1;
    response.writeHead(204).end();
    return;
  }

  response.writeHead(404).end();
}

async function runMergeAction(
  options: {
    inputs?: Record<string, string>;
    eventName?: string;
    eventPayload?: Record<string, unknown>;
  } = {},
) {
  const output = join(directory, 'output');
  const summary = join(directory, 'summary');
  const eventPath = join(directory, 'event.json');
  await writeFile(output, '');
  await writeFile(summary, '');
  await writeFile(eventPath, JSON.stringify(options.eventPayload ?? {}));

  const values: Record<string, string> = {
    name: 'merge',
    repository: 'example/project',
    'github-token': 'fixture-token',
    'base-branch': 'main',
    'head-branch-prefix': 'monochange/release/',
    'merge-method': 'fast-forward',
    'minimum-reviewer-permission': 'admin',
    'require-green-checks': 'true',
    'required-failing-check': '',
    'update-branch-on-failure': 'false',
    'trigger-command': '/merge',
    comment: 'never',
    ...options.inputs,
  };

  let succeeded = true;
  let stdout = '';
  let stderr = '';

  try {
    const result = await execute(process.execPath, [bundle], {
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GITHUB_API_URL: apiUrl,
        GITHUB_EVENT_NAME: options.eventName ?? 'workflow_dispatch',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_ACTOR: 'maintainer',
        GITHUB_REPOSITORY: 'example/project',
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        ...Object.fromEntries(
          Object.entries(values).map(([key, value]) => [`INPUT_${key.toUpperCase()}`, value]),
        ),
      },
    });
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (error) {
    succeeded = false;
    if (error instanceof Error && 'stdout' in error && typeof error.stdout === 'string') {
      stdout = error.stdout;
    }
    if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string') {
      stderr = error.stderr;
    }
  }

  const contents = await readFile(output, 'utf8');
  const outputs: Record<string, string> = {};
  const entries = contents.matchAll(/^(.*?)<<([^\n]+)\n([\s\S]*?)\n\2$/gm);

  for (const entry of entries) {
    if (entry[1] && entry[3] !== undefined) {
      outputs[entry[1]] = entry[3];
    }
  }

  return {
    succeeded,
    outputs,
    summary: (await readFile(summary, 'utf8')) || `${stdout}\n${stderr}`,
  };
}

function registerPulls(pages: FixturePull[][]): void {
  openPullPages = pages;
  pullsByNumber = new Map();
  for (const page of pages) {
    for (const pr of page) {
      pullsByNumber.set(pr.number, pr);
    }
  }
}

describe('merge cohort selection and pagination', () => {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'merge-cohort-'));
    remote = join(directory, 'remote.git');
    forkRemote = join(directory, 'fork.git');
    await execute('git', ['init', '--bare', remote]);
    const rootSha = await commit({ gitDir: remote, file: 'root.txt', content: 'root' });
    baseSha = await commit({
      gitDir: remote,
      file: 'base.txt',
      content: 'base',
      parent: rootSha,
    });
    await git(remote, ['update-ref', 'refs/heads/main', baseSha]);
    await execute('git', ['clone', '--bare', remote, forkRemote]);

    openPullPages = [];
    pullsByNumber = new Map();
    checksBySha = new Map();
    requests = [];
    dispatches = 0;
    role = 'admin';
    onPullGet = undefined;
    pullGetCounts = new Map();

    server = createServer((request, response) => {
      void serve(request, response).catch((error: unknown) => {
        response.writeHead(500).end(String(error));
      });
    });
    await new Promise<void>((done) => {
      server.listen(0, '127.0.0.1', done);
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Missing fixture API address');
    }
    apiUrl = `http://127.0.0.1:${address.port}`;
  }, 60_000);

  afterEach(async () => {
    await new Promise<void>((done, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else done();
      });
    });
    await rm(directory, { recursive: true, force: true });
  });

  it('paginates past 100 open PRs to find a unique named rolling cohort PR and emits cohort output', async () => {
    const sdkSha = await createFastForwardHead({ branch: 'monochange/release/sdk' });
    const siblingSha = await createFastForwardHead({ branch: 'monochange/release/sdk-extra' });
    const page1: FixturePull[] = [
      {
        number: 1,
        baseRef: 'main',
        headRef: 'monochange/release/sdk-extra',
        body: rollingBody({ cohort: 'sdk-extra' }),
        sha: siblingSha,
      },
      ...Array.from({ length: 99 }, (_, index) => ({
        number: index + 2,
        baseRef: 'main',
        headRef: `feat/change-${index + 2}`,
        body: 'Normal PR',
        sha: baseSha,
      })),
    ];
    const page2: FixturePull[] = [
      {
        number: 101,
        baseRef: 'main',
        headRef: 'monochange/release/sdk',
        body: rollingBody({ cohort: 'sdk', fingerprint: 'fp-123' }),
        sha: sdkSha,
      },
    ];
    registerPulls([page1, page2]);

    const result = await runMergeAction({
      inputs: { cohort: 'sdk', 'head-branch-prefix': 'monochange/release' },
    });

    expect(result.succeeded, result.summary).toBe(true);
    expect(result.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: 'sdk',
      'pull-request-number': '101',
      'head-sha': sdkSha,
    });
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(sdkSha);
    expect(requests.filter((entry) => entry.includes('/pulls?'))).toHaveLength(2);
  }, 60_000);

  it('rejects duplicate matches across pages in both legacy and cohort modes with no side effects', async () => {
    const sha1 = await createFastForwardHead({ branch: 'monochange/release/sdk/cut-1' });
    const sha2 = await createFastForwardHead({ branch: 'monochange/release/sdk/cut-2' });
    const page1: FixturePull[] = [
      {
        number: 10,
        baseRef: 'main',
        headRef: 'monochange/release/sdk/cut-1',
        body: cutBody({
          cut_id: 'cut-1',
          head_branch: 'monochange/release/sdk/cut-1',
          cut_base_branch: 'main',
          base_branch: 'main',
          cohort: 'sdk',
        }),
        sha: sha1,
      },
      ...Array.from({ length: 99 }, (_, index) => ({
        number: index + 11,
        baseRef: 'main',
        headRef: `feat/work-${index}`,
        sha: baseSha,
      })),
    ];
    const page2: FixturePull[] = [
      {
        number: 200,
        baseRef: 'main',
        headRef: 'monochange/release/sdk/cut-2',
        body: cutBody({
          cut_id: 'cut-2',
          head_branch: 'monochange/release/sdk/cut-2',
          cut_base_branch: 'main',
          base_branch: 'main',
          cohort: 'sdk',
        }),
        sha: sha2,
      },
    ];
    registerPulls([page1, page2]);

    const cohortResult = await runMergeAction({ inputs: { cohort: 'sdk' } });
    expect(cohortResult.succeeded).toBe(false);
    expect(cohortResult.summary).toContain('found 2');
    expect(cohortResult.outputs.cohort).toBe('');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(baseSha);

    requests = [];
    const legacyResult = await runMergeAction();
    expect(legacyResult.succeeded).toBe(false);
    expect(legacyResult.summary).toContain('found 2');
    expect(legacyResult.outputs.cohort).toBe('');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(baseSha);
  }, 60_000);

  it('selects implicit default frozen cut and rolling default PRs cleanly', async () => {
    const cutBaseSha = await commit({
      gitDir: remote,
      file: 'cut-base.txt',
      content: 'cut-base',
      parent: baseSha,
    });
    await git(remote, ['update-ref', 'refs/heads/release/cut-base', cutBaseSha]);
    const cutHeadSha = await createFastForwardHead({
      branch: 'monochange/release/cut-2026',
      baseRef: 'release/cut-base',
    });
    const sdkSha = await createFastForwardHead({
      branch: 'monochange/release/sdk/cut-2026',
      baseRef: 'release/cut-base',
    });

    registerPulls([
      [
        {
          number: 50,
          baseRef: 'release/cut-base',
          headRef: 'monochange/release/sdk/cut-2026',
          body: cutBody({
            cut_id: 'cut-2026',
            head_branch: 'monochange/release/sdk/cut-2026',
            cut_base_branch: 'release/cut-base',
            base_branch: 'main',
            cohort: 'sdk',
          }),
          sha: sdkSha,
        },
        {
          number: 51,
          baseRef: 'release/cut-base',
          headRef: 'monochange/release/cut-2026',
          body: cutBody({
            cut_id: 'cut-2026',
            head_branch: 'monochange/release/cut-2026',
            cut_base_branch: 'release/cut-base',
            base_branch: 'main',
          }),
          sha: cutHeadSha,
        },
      ],
    ]);

    const cutResult = await runMergeAction({
      inputs: { 'base-branch': 'release/cut-base', cohort: 'default' },
    });

    expect(cutResult.succeeded, cutResult.summary).toBe(true);
    expect(cutResult.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: 'default',
      'pull-request-number': '51',
    });
    expect(await git(remote, ['rev-parse', 'refs/heads/release/cut-base'])).toBe(cutHeadSha);

    const rollingDefaultSha = await createFastForwardHead({ branch: 'monochange/release/release' });
    registerPulls([
      [
        {
          number: 52,
          baseRef: 'main',
          headRef: 'monochange/release/release',
          body: rollingBody({ cohort: 'default', fingerprint: 'fp-default' }),
          sha: rollingDefaultSha,
        },
      ],
    ]);

    const rollingResult = await runMergeAction({ inputs: { cohort: 'default' } });
    expect(rollingResult.succeeded, rollingResult.summary).toBe(true);
    expect(rollingResult.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: 'default',
      'pull-request-number': '52',
    });
  }, 60_000);

  it('preserves unmarked legacy PR behavior without cohort input and emits identified cohort when marked', async () => {
    const legacySha = await createFastForwardHead({ branch: 'monochange/release/release' });
    const page1: FixturePull[] = Array.from({ length: 100 }, (_, index) => ({
      number: index + 1,
      baseRef: 'main',
      headRef: `feat/item-${index + 1}`,
      sha: baseSha,
    }));
    const page2: FixturePull[] = [
      {
        number: 105,
        baseRef: 'main',
        headRef: 'monochange/release/release',
        body: 'Legacy unmarked PR',
        sha: legacySha,
      },
    ];
    registerPulls([page1, page2]);

    const legacyResult = await runMergeAction();
    expect(legacyResult.succeeded, legacyResult.summary).toBe(true);
    expect(legacyResult.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: '',
      'pull-request-number': '105',
    });

    const sdkSha = await createFastForwardHead({ branch: 'monochange/release/sdk' });
    registerPulls([
      [
        {
          number: 106,
          baseRef: 'main',
          headRef: 'monochange/release/sdk',
          body: rollingBody({ cohort: 'sdk' }),
          sha: sdkSha,
        },
      ],
    ]);

    const markedNoFilter = await runMergeAction({ inputs: { 'dry-run': 'true' } });
    expect(markedNoFilter.succeeded, markedNoFilter.summary).toBe(true);
    expect(markedNoFilter.outputs).toMatchObject({
      result: 'dry-run',
      merged: 'false',
      cohort: 'sdk',
      'pull-request-number': '106',
    });
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(legacySha);
  }, 60_000);

  it('enforces cohort selector on explicit and event-derived PRs before checks, hooks, or git', async () => {
    const webSha = await createFastForwardHead({ branch: 'monochange/release/web' });
    const sdkSha = await createFastForwardHead({ branch: 'monochange/release/sdk' });
    registerPulls([
      [
        {
          number: 60,
          baseRef: 'main',
          headRef: 'monochange/release/web',
          title: 'Release sdk',
          labels: [{ name: 'cohort:sdk' }],
          body: rollingBody({ cohort: 'web' }),
          sha: webSha,
        },
        {
          number: 61,
          baseRef: 'main',
          headRef: 'monochange/release/sdk',
          body: rollingBody({ cohort: 'sdk' }),
          sha: sdkSha,
        },
      ],
    ]);

    const explicitReject = await runMergeAction({
      inputs: {
        'pull-request': '60',
        cohort: 'sdk',
        'post-update-workflow': 'checks.yml',
      },
    });
    expect(explicitReject.succeeded).toBe(false);
    expect(explicitReject.summary).toContain('belongs to cohort `web`, expected `sdk`');
    expect(explicitReject.outputs.cohort).toBe('');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);
    expect(dispatches).toBe(0);
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(baseSha);

    requests = [];
    const eventReject = await runMergeAction({
      eventName: 'issue_comment',
      eventPayload: {
        comment: { body: '/merge' },
        issue: { number: 60, pull_request: {} },
      },
      inputs: { cohort: 'sdk' },
    });
    expect(eventReject.succeeded).toBe(false);
    expect(eventReject.summary).toContain('belongs to cohort `web`, expected `sdk`');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);

    const eventAccept = await runMergeAction({
      eventName: 'issue_comment',
      eventPayload: {
        comment: { body: '/merge' },
        issue: { number: 61, pull_request: {} },
      },
      inputs: { cohort: 'sdk' },
    });
    expect(eventAccept.succeeded, eventAccept.summary).toBe(true);
    expect(eventAccept.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: 'sdk',
      'pull-request-number': '61',
    });

    requests = [];
    const pullRequestEventReject = await runMergeAction({
      eventName: 'pull_request',
      eventPayload: {
        pull_request: { number: 60 },
      },
      inputs: { cohort: 'sdk' },
    });
    expect(pullRequestEventReject.succeeded).toBe(false);
    expect(pullRequestEventReject.summary).toContain('belongs to cohort `web`, expected `sdk`');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);
  }, 60_000);

  it('rejects forks by default, ignores forks when a same-repo PR matches, and allows forks when opted in', async () => {
    const forkSha = await createFastForwardHead({
      branch: 'monochange/release/sdk',
      gitDir: forkRemote,
    });
    const forkPr: FixturePull = {
      number: 70,
      baseRef: 'main',
      headRef: 'monochange/release/sdk',
      body: rollingBody({ cohort: 'sdk' }),
      headRepoFullName: 'fork/project',
      headCloneUrl: forkRemote,
      sha: forkSha,
    };

    registerPulls([[forkPr]]);

    const forkAutoReject = await runMergeAction({ inputs: { cohort: 'sdk' } });
    expect(forkAutoReject.succeeded).toBe(false);
    expect(forkAutoReject.summary).toContain('Ignored 1 cross-repository pull request');
    expect(requests.some((entry) => entry.includes('/check-runs'))).toBe(false);

    const forkExplicitReject = await runMergeAction({
      inputs: { cohort: 'sdk', 'pull-request': '70' },
    });
    expect(forkExplicitReject.succeeded).toBe(false);
    expect(forkExplicitReject.summary).toContain('must come from the same repository');
    expect(requests.some((entry) => entry.includes('/check-runs'))).toBe(false);

    const forkAllowed = await runMergeAction({
      inputs: { cohort: 'sdk', 'allow-cross-repository': 'true' },
    });
    expect(forkAllowed.succeeded, forkAllowed.summary).toBe(true);
    expect(forkAllowed.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: 'sdk',
      'pull-request-number': '70',
    });
  }, 60_000);

  it('re-verifies fetched PR metadata before checks and again before final fast-forward push', async () => {
    const sdkSha = await createFastForwardHead({ branch: 'monochange/release/sdk' });
    const pr: FixturePull = {
      number: 80,
      baseRef: 'main',
      headRef: 'monochange/release/sdk',
      body: rollingBody({ cohort: 'sdk' }),
      sha: sdkSha,
    };
    registerPulls([[pr]]);

    // Mutate PR body on first pulls.get (between list and validation before checks).
    onPullGet = (_pullNumber, readCount, target) => {
      if (readCount === 1) {
        target.body = 'Marker removed concurrently';
      }
    };

    const tamperedBeforeChecks = await runMergeAction({ inputs: { cohort: 'sdk' } });
    expect(tamperedBeforeChecks.succeeded).toBe(false);
    expect(tamperedBeforeChecks.summary).toContain('missing authoritative cohort metadata');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(baseSha);

    // Mutate PR body on second pulls.get (right before final base push).
    requests = [];
    pullGetCounts = new Map();
    pr.body = rollingBody({ cohort: 'sdk' });
    onPullGet = (_pullNumber, readCount, target) => {
      if (readCount === 2) {
        target.body = null;
      }
    };

    const tamperedBeforePush = await runMergeAction({ inputs: { 'pull-request': '80' } });
    expect(tamperedBeforePush.succeeded).toBe(false);
    expect(tamperedBeforePush.summary).toContain('cohort metadata changed after check validation');
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(baseSha);
  }, 60_000);

  it('rejects malformed cohort input and sibling prefix/title spoofing with no side effects', async () => {
    const badInput = await runMergeAction({ inputs: { cohort: 'all' } });
    expect(badInput.succeeded).toBe(false);
    expect(badInput.summary).toContain('Malformed `cohort` input');
    expect(requests).toHaveLength(0);

    const siblingPrefixSha = await createFastForwardHead({
      branch: 'monochange/release-other/sdk',
    });
    registerPulls([
      [
        {
          number: 90,
          baseRef: 'main',
          headRef: 'monochange/release-other/sdk',
          title: 'Release sdk',
          labels: [{ name: 'cohort:sdk' }],
          body: rollingBody({ cohort: 'sdk' }),
          sha: siblingPrefixSha,
        },
      ],
    ]);

    const siblingReject = await runMergeAction({
      inputs: {
        cohort: 'sdk',
        'head-branch-prefix': 'monochange/release',
      },
    });
    expect(siblingReject.succeeded).toBe(false);
    expect(siblingReject.summary).toContain('found 0');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(baseSha);

    requests = [];
    const cutMismatchSha = await createFastForwardHead({
      branch: 'monochange/release/sdk/cut-99',
    });
    registerPulls([
      [
        {
          number: 91,
          baseRef: 'main',
          headRef: 'monochange/release/sdk/cut-99',
          body: cutBody({
            cut_id: 'cut-99',
            head_branch: 'monochange/release/sdk/cut-99',
            cut_base_branch: 'release-other',
            base_branch: 'main',
            cohort: 'sdk',
          }),
          sha: cutMismatchSha,
        },
      ],
    ]);

    const cutBaseMismatchReject = await runMergeAction({ inputs: { cohort: 'sdk' } });
    expect(cutBaseMismatchReject.succeeded).toBe(false);
    expect(cutBaseMismatchReject.summary).toContain('cut_base_branch');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(baseSha);
  }, 60_000);

  it('handles real CLI combined cohort-meta and cut-meta PR bodies for named, default, fingerprinted, and conflicting cases', async () => {
    const sdkCutBaseSha = await commit({
      gitDir: remote,
      file: 'sdk-cut-base.txt',
      content: 'sdk-cut-base',
      parent: baseSha,
    });
    await git(remote, ['update-ref', 'refs/heads/release/sdk/v2.0.0', sdkCutBaseSha]);
    const sdkCutHeadSha = await createFastForwardHead({
      branch: 'monochange/release/sdk/v2.0.0',
      baseRef: 'release/sdk/v2.0.0',
    });

    const namedCombinedBody = [
      '<!-- monochange:cohort-meta {"cohort":"sdk"} -->',
      '<!-- monochange:cut-meta:start {"cut_id":"v2.0.0","base_branch":"main","cut_base_branch":"release/sdk/v2.0.0","head_branch":"monochange/release/sdk/v2.0.0","cut_base_commit":"0123456789abcdef0123456789abcdef01234567","targets":["sdk@2.0.0"],"cohort":"sdk"} monochange:cut-meta:end -->',
    ].join('\n');

    registerPulls([
      [
        {
          number: 110,
          baseRef: 'release/sdk/v2.0.0',
          headRef: 'monochange/release/sdk/v2.0.0',
          body: namedCombinedBody,
          sha: sdkCutHeadSha,
        },
      ],
    ]);

    const namedCombinedResult = await runMergeAction({
      inputs: {
        'base-branch': 'release/sdk/v2.0.0',
        cohort: 'sdk',
      },
    });
    expect(namedCombinedResult.succeeded, namedCombinedResult.summary).toBe(true);
    expect(namedCombinedResult.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: 'sdk',
      'pull-request-number': '110',
    });
    expect(await git(remote, ['rev-parse', 'refs/heads/release/sdk/v2.0.0'])).toBe(sdkCutHeadSha);

    const defaultCutBaseSha = await commit({
      gitDir: remote,
      file: 'default-cut-base.txt',
      content: 'default-cut-base',
      parent: baseSha,
    });
    await git(remote, ['update-ref', 'refs/heads/release/v1.0.0', defaultCutBaseSha]);
    const defaultCutHeadSha = await createFastForwardHead({
      branch: 'monochange/release/v1.0.0',
      baseRef: 'release/v1.0.0',
    });

    const defaultCombinedBody = [
      rollingBody({
        cohort: 'default',
        changesets: ['.changeset/default-change.md'],
        writes: ['package.json'],
      }),
      cutBody({
        cut_id: 'v1.0.0',
        base_branch: 'main',
        cut_base_branch: 'release/v1.0.0',
        head_branch: 'monochange/release/v1.0.0',
        cut_base_commit: '0123456789abcdef0123456789abcdef01234567',
        targets: ['app@1.0.0'],
      }),
    ].join('\n');

    registerPulls([
      [
        {
          number: 111,
          baseRef: 'release/v1.0.0',
          headRef: 'monochange/release/v1.0.0',
          body: defaultCombinedBody,
          sha: defaultCutHeadSha,
        },
      ],
    ]);

    const defaultCombinedResult = await runMergeAction({
      inputs: {
        'base-branch': 'release/v1.0.0',
        cohort: 'default',
      },
    });
    expect(defaultCombinedResult.succeeded, defaultCombinedResult.summary).toBe(true);
    expect(defaultCombinedResult.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: 'default',
      'pull-request-number': '111',
    });

    requests = [];
    const conflictingHeadSha = await createFastForwardHead({
      branch: 'monochange/release/sdk/v3.0.0',
    });
    registerPulls([
      [
        {
          number: 112,
          baseRef: 'main',
          headRef: 'monochange/release/sdk/v3.0.0',
          body: [
            rollingBody({ cohort: 'web', changesets: ['a.md'], writes: ['b.json'] }),
            cutBody({
              cut_id: 'v3.0.0',
              base_branch: 'main',
              cut_base_branch: 'main',
              head_branch: 'monochange/release/sdk/v3.0.0',
              cohort: 'sdk',
            }),
          ].join('\n'),
          sha: conflictingHeadSha,
        },
      ],
    ]);

    const conflictingResult = await runMergeAction({ inputs: { cohort: 'sdk' } });
    expect(conflictingResult.succeeded).toBe(false);
    expect(conflictingResult.summary).toContain('conflicting cohort owners');
    expect(conflictingResult.outputs.cohort).toBe('');
    expect(
      requests.some((entry) => entry.includes('/check-runs') || entry.includes('/permission')),
    ).toBe(false);
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(baseSha);
  }, 60_000);

  it('preserves literal startsWith for custom non-slash head-branch-prefix on unmarked legacy PRs in auto and explicit modes', async () => {
    const legacyHeadSha = await createFastForwardHead({ branch: 'release-v1' });
    registerPulls([
      [
        {
          number: 120,
          baseRef: 'main',
          headRef: 'release-v1',
          body: 'Unmarked legacy release PR',
          sha: legacyHeadSha,
        },
      ],
    ]);

    const autoDryRun = await runMergeAction({
      inputs: {
        'head-branch-prefix': 'release-',
        'dry-run': 'true',
      },
    });
    expect(autoDryRun.succeeded, autoDryRun.summary).toBe(true);
    expect(autoDryRun.outputs).toMatchObject({
      result: 'dry-run',
      merged: 'false',
      cohort: '',
      'pull-request-number': '120',
    });

    const explicitMerge = await runMergeAction({
      inputs: {
        'head-branch-prefix': 'release-',
        'pull-request': '120',
      },
    });
    expect(explicitMerge.succeeded, explicitMerge.summary).toBe(true);
    expect(explicitMerge.outputs).toMatchObject({
      result: 'fast-forwarded',
      merged: 'true',
      cohort: '',
      'pull-request-number': '120',
    });
    expect(await git(remote, ['rev-parse', 'refs/heads/main'])).toBe(legacyHeadSha);
  }, 60_000);
});
