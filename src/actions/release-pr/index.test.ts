import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as core from '@actions/core';

import * as github from '../../shared/github';
import { runReleasePr } from './index';

vi.mock('@actions/core');

vi.mock('../../shared/github', () => ({
  context: {
    actor: 'octocat',
    eventName: 'push',
    payload: {},
    repo: { owner: 'monochange', repo: 'actions' },
  },
  getOctokit: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn().mockRejectedValue(new Error('no prepared release')),
}));

vi.mock('../../shared/cli-environment', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  defaultGitIdentity: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../shared/exec', () => ({
  exec: vi.fn(),
  execRequired: vi.fn(),
}));

vi.mock('../../shared/monochange-cli', () => ({
  resolveMonochange: vi.fn(),
}));

import { exec, execRequired } from '../../shared/exec';
import { resolveMonochange } from '../../shared/monochange-cli';

const mockExec = vi.mocked(execRequired);
const mockProbe = vi.mocked(exec);
const mockResolve = vi.mocked(resolveMonochange);
const mockCore = vi.mocked(core);
const mockGithub = vi.mocked(github);

/**
 * What a real monochange CLI printed for `step open-release-request --format json`.
 * The `handwritten-` fixture isolates the number and URL fields added in 0.27.1.
 */
function cliOutput(name: string): string {
  return readFileSync(
    new URL(`../../shared/fixtures/open-release-request/${name}.json`, import.meta.url),
    'utf8',
  );
}

/** The CLI output with another cohort in its manifest. */
function cliOutputWithCohort(cohort: unknown): string {
  return JSON.stringify({ ...JSON.parse(cliOutput('rolling-cohort')), manifest: { cohort } });
}

/** The last value of every output. */
function outputs(): Record<string, unknown> {
  return Object.fromEntries(mockCore.setOutput.mock.calls);
}

const MODERN_HELP = [
  'Open or update the hosted release request from prepared release state',
  '',
  'Usage: monochange step open-release-request [OPTIONS]',
  '',
  'Options:',
  '      --format <FORMAT>                Output format for the command result [possible values: text, json]',
  '      --refresh                        Explicitly re-cut an already-open frozen release cut from the latest base commit',
  '      --cohort <COHORT>                Release cohort to prepare',
  '      --pull-request <PULL_REQUEST>    Pull request to refresh',
  '  -h, --help                           Print help',
  '',
  'Examples:',
  '  monochange step open-release-request --dry-run --format json',
  '',
  'Notes:',
  '  - Use --pull-request to scope refresh comments.',
].join('\n');

const LEGACY_HELP = [
  'Open or update the hosted release request from prepared release state',
  '',
  'Usage: monochange step open-release-request [OPTIONS]',
  '',
  'Options:',
  '      --format <FORMAT>                Output format for the command result [possible values: text, json]',
  '      --from <FROM>                    Git ref to use as the release source',
  '      --refresh                        Explicitly re-cut an already-open frozen release cut from the latest base commit',
  '      --banner-only                    Update only the status banner on an already-open cut PR',
  '  -h, --help                           Print help',
  '',
  'Examples:',
  '  monochange step open-release-request --refresh --pull-request 42 --format json',
  '',
  'Notes:',
  '  - Prose mentioning --cohort or --pull-request does not advertise those options.',
].join('\n');

/** Every monochange step that ran, in order. */
function executedSteps(): string[] {
  return mockExec.mock.calls.map(([, args]) => String(args[1]));
}

function helpProbes(): unknown[] {
  return mockProbe.mock.calls.filter(([command]) => command === 'monochange');
}

const OPENED = ['prepare-release', 'commit-release', 'open-release-request'];

function setCommentContext(options: {
  actor?: string;
  body?: unknown;
  isPullRequest?: boolean;
  number?: unknown;
}): void {
  const issue =
    options.isPullRequest === false
      ? {}
      : {
          ...(Object.hasOwn(options, 'number') ? { number: options.number } : { number: 42 }),
          pull_request: {},
        };

  Object.assign(mockGithub.context, {
    actor: options.actor ?? 'octocat',
    eventName: 'issue_comment',
    payload: {
      comment: options.body === undefined ? undefined : { body: options.body },
      issue,
    },
    repo: { owner: 'monochange', repo: 'actions' },
  });
}

function setInputs(values: Record<string, string> = {}): void {
  mockCore.getInput.mockImplementation((name) => {
    if (Object.hasOwn(values, name)) {
      return values[name] ?? '';
    }

    return name === 'github-token' ? 'secret-token' : '';
  });
}

function mockCollaboratorPermission(data: { permission: string; role_name?: string }): void {
  const getCollaboratorPermissionLevel = vi.fn().mockResolvedValue({ data });

  mockGithub.getOctokit.mockReturnValue({
    rest: {
      repos: {
        getCollaboratorPermissionLevel,
      },
    },
  } as unknown as ReturnType<typeof github.getOctokit>);
}

describe('runReleasePr', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(mockGithub.context, {
      actor: 'octocat',
      eventName: 'push',
      payload: {},
      repo: { owner: 'monochange', repo: 'actions' },
    });
    mockCore.getInput.mockReturnValue('');
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });
    mockProbe.mockResolvedValue({ exitCode: 0, stderr: '', stdout: MODERN_HELP });
    mockExec.mockResolvedValue(cliOutput('rolling'));
  });

  it('runs release-pr and sets outputs', async () => {
    await runReleasePr();
    expect(mockResolve).toHaveBeenCalledWith('true');
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json'],
      {
        cwd: '.',
      },
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  // Up to 0.27.0, the CLI reports no number or URL for a pull request that it just opened.
  it.each([
    { base: 'main', cohort: '', head: 'monochange/release/release', name: 'rolling' },
    {
      base: 'main',
      cohort: 'frontend',
      head: 'monochange/release/frontend',
      name: 'rolling-cohort',
    },
    { base: 'release/v1.1.0', cohort: '', head: 'monochange/release/v1.1.0', name: 'cut' },
    {
      base: 'release/backend/v1.1.0',
      cohort: 'backend',
      head: 'monochange/release/backend/v1.1.0',
      name: 'cut-cohort',
    },
  ])('reads the outputs of a new release request ($name)', async ({ base, cohort, head, name }) => {
    mockExec.mockResolvedValue(cliOutput(name));

    await runReleasePr();

    expect(outputs()).toEqual({
      'base-branch': base,
      cohort,
      'head-branch': head,
      json: JSON.stringify(JSON.parse(cliOutput(name))),
      'release-request-number': '',
      'release-request-url': '',
      result: 'success',
    });
  });

  it('reads the pull request that a newer CLI just opened', async () => {
    mockExec.mockResolvedValue(cliOutput('handwritten-new-request'));

    await runReleasePr();

    expect(outputs()).toMatchObject({
      'base-branch': 'main',
      'head-branch': 'monochange/release/frontend',
      'release-request-number': '42',
      'release-request-url': 'https://github.com/acme/cohorts/pull/42',
      result: 'success',
    });
  });

  it.each([
    { base: 'release/v1.1.0', head: 'monochange/release/v1.1.0', name: 'open-cut' },
    {
      base: 'release/backend/v1.1.0',
      head: 'monochange/release/backend/v1.1.0',
      name: 'open-cut-cohort',
    },
  ])('reads the outputs of a cut that is already open ($name)', async ({ base, head, name }) => {
    mockExec.mockResolvedValue(cliOutput(name));

    await runReleasePr();

    expect(outputs()).toMatchObject({
      'base-branch': base,
      'head-branch': head,
      'release-request-number': '1',
      'release-request-url': 'https://github.com/acme/cohorts/pull/1',
      result: 'success',
    });
  });

  it.each([
    { branch: 'release/v1.1.0', inputs: {}, name: 'untagged-cut' },
    {
      branch: 'release/backend/v1.1.0',
      inputs: { cohort: 'backend', format: 'text' },
      name: 'untagged-cut-cohort',
    },
  ])('skips when a merged cut has no tag yet ($name)', async ({ branch, inputs, name }) => {
    setInputs(inputs);
    mockExec.mockResolvedValue(cliOutput(name));

    await runReleasePr();

    expect(executedSteps()).toEqual(['open-release-request', 'prepare-release', 'commit-release']);
    expect(outputs()).toEqual({
      'base-branch': '',
      cohort: '',
      'head-branch': '',
      json: JSON.stringify(JSON.parse(cliOutput(name))),
      'release-request-number': '',
      'release-request-url': '',
      result: 'skipped',
    });
    expect(mockCore.warning).toHaveBeenCalledWith(
      expect.stringContaining(`the release cut on \`${branch}\` is merged but not tagged`),
    );
  });

  it.each(['backend', 'default'])(
    'forwards trimmed explicit cohort %s and emits it as the cohort output',
    async (cohort) => {
      mockCore.getInput.mockImplementation((name) => {
        if (name === 'cohort') return ` ${cohort} `;
        return '';
      });

      await runReleasePr();

      expect(mockExec).toHaveBeenCalledWith(
        'monochange',
        ['step', 'open-release-request', '--format', 'json', '--cohort', cohort],
        { cwd: '.' },
      );
      expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', cohort);
    },
  );

  it.each(['default', 'backend'])(
    'emits the authoritative CLI cohort %s when the selector is omitted',
    async (cohort) => {
      mockExec.mockResolvedValue(cliOutputWithCohort(cohort));

      await runReleasePr();

      expect(mockExec).toHaveBeenCalledWith(
        'monochange',
        ['step', 'open-release-request', '--format', 'json'],
        { cwd: '.' },
      );
      expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', cohort);
    },
  );

  it.each([undefined, null, ''])(
    'treats absent authoritative CLI cohort %j as empty',
    async (cohort) => {
      mockExec.mockResolvedValue(cliOutputWithCohort(cohort));

      await runReleasePr();

      expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    },
  );

  it('accepts an authoritative CLI cohort matching the explicit selector', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'backend' : ''));
    mockExec.mockResolvedValue(cliOutputWithCohort('backend'));

    await runReleasePr();

    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', 'backend');
  });

  it('rejects a CLI cohort that conflicts with the explicit selector and clears cohort output', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'backend' : ''));
    mockExec.mockResolvedValue(cliOutputWithCohort('web'));

    await expect(runReleasePr()).rejects.toThrow(
      'Conflicting cohort from monochange step open-release-request: response cohort `web` does not match requested cohort `backend`.',
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('cohort', 'backend');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'success');
  });

  it.each([
    ['reserved cohort', 'all'],
    ['uppercase cohort', 'Backend'],
    ['padded cohort', ' backend '],
    ['non-string cohort', 42],
  ])(
    'rejects malformed authoritative CLI cohort metadata (%s) and clears cohort output',
    async (_label, cohort) => {
      mockExec.mockResolvedValue(cliOutputWithCohort(cohort));

      await expect(runReleasePr()).rejects.toThrow(
        'Malformed `cohort` in monochange step open-release-request response',
      );
      expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    },
  );

  it.each(['all', 'release', 'Web', 'web api', 'web--api'])(
    'rejects malformed explicit cohort %j before CLI setup or execution',
    async (cohort) => {
      mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? cohort : ''));

      await expect(runReleasePr()).rejects.toThrow('Malformed `cohort` input');
      expect(mockResolve).not.toHaveBeenCalled();
      expect(mockExec).not.toHaveBeenCalled();
      expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    },
  );

  it('logs debug info', async () => {
    mockCore.getInput.mockImplementation((name: string) => {
      if (name === 'debug') return 'true';
      return '';
    });

    await runReleasePr();

    expect(mockCore.info).toHaveBeenCalled();
  });

  it('masks the token and passes it only to the CLI', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'github-token') return 'secret-token';
      return '';
    });

    await runReleasePr();

    expect(mockCore.setSecret).toHaveBeenCalledWith('secret-token');
    expect(mockCore.exportVariable).not.toHaveBeenCalled();
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json'],
      { cwd: '.', env: expect.objectContaining({ GITHUB_TOKEN: 'secret-token' }) },
    );
  });

  it('outputs dry-run values without running command', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'cohort') return ' backend ';
      if (name === 'dry-run') return 'true';
      if (name === 'github-token') return 'secret-token';
      return '';
    });

    await runReleasePr();

    expect(mockExec).not.toHaveBeenCalled();
    expect(mockProbe).not.toHaveBeenCalled();
    expect(mockCore.setSecret).not.toHaveBeenCalled();
    expect(mockCore.exportVariable).not.toHaveBeenCalled();
    expect(mockCore.info).toHaveBeenCalledWith(expect.stringContaining('--cohort backend'));
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('cohort', 'backend');
  });

  it('outputs empty values when parsed is undefined', async () => {
    mockExec.mockResolvedValue('not json');

    await runReleasePr();

    expect(mockCore.setOutput).toHaveBeenCalledWith('release-request-number', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('head-branch', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('base-branch', '');
  });

  it('skips with empty outputs when there is nothing to release', async () => {
    mockExec.mockImplementation(async (_command, args) => {
      throw new Error(
        args[1] === 'prepare-release'
          ? 'no changeset files were found in `.changeset`'
          : '`OpenReleaseRequest` requires a previous `PrepareRelease` step',
      );
    });

    await runReleasePr();

    expect(executedSteps()).toEqual(['open-release-request', 'prepare-release']);
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-request-number', '');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'success');
  });

  it('throws when execRequired fails', async () => {
    mockExec.mockRejectedValue(new Error('monochange step open-release-request failed'));

    await expect(runReleasePr()).rejects.toThrow('monochange step open-release-request failed');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  it('clears cohort output when CLI execution fails with an explicit selector', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'backend' : ''));
    mockExec.mockRejectedValue(new Error('monochange step open-release-request failed'));

    await expect(runReleasePr()).rejects.toThrow('monochange step open-release-request failed');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('cohort', 'backend');
  });

  it('forwards refresh, banner-only, from, and cohort flags', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'cohort') return ' backend ';
      if (name === 'refresh') return 'true';
      if (name === 'banner-only') return 'true';
      if (name === 'from') return 'origin/main';
      return '';
    });

    await runReleasePr();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      [
        'step',
        'open-release-request',
        '--format',
        'json',
        '--refresh',
        '--banner-only',
        '--from',
        'origin/main',
        '--cohort',
        'backend',
      ],
      { cwd: '.' },
    );
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('accepts minimum-reviewer-permission=write for /refresh comments', async () => {
    setCommentContext({ body: '/refresh' });
    mockCollaboratorPermission({ permission: 'write', role_name: 'write' });
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'github-token') return 'secret-token';
      if (name === 'minimum-reviewer-permission') return 'write';
      return '';
    });

    await runReleasePr();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json', '--refresh', '--pull-request', '42'],
      expect.objectContaining({ cwd: '.' }),
    );
  });

  it('uses role_name so maintain permission authorizes maintainers and rejects write-only users', async () => {
    setCommentContext({ body: 'please /refresh' });
    mockCollaboratorPermission({ permission: 'write', role_name: 'maintain' });
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'github-token') return 'secret-token';
      return '';
    });

    await runReleasePr();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json', '--refresh', '--pull-request', '42'],
      expect.any(Object),
    );

    vi.clearAllMocks();
    setCommentContext({ body: '/refresh' });
    mockCollaboratorPermission({ permission: 'write', role_name: 'write' });
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'github-token') return 'secret-token';
      return '';
    });

    await expect(runReleasePr()).rejects.toThrow(
      'Actor `octocat` has `write` permission, which does not meet required `maintain` permission for `/refresh`.',
    );
    expect(mockExec).not.toHaveBeenCalled();
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('falls back to data.permission when role_name is absent and supports push/admin', async () => {
    setCommentContext({ body: '/recut' });
    mockCollaboratorPermission({ permission: 'write' });
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'github-token') return 'secret-token';
      if (name === 'minimum-reviewer-permission') return 'push';
      if (name === 'refresh-command') return '/recut';
      return '';
    });

    await runReleasePr();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json', '--refresh', '--pull-request', '42'],
      expect.any(Object),
    );

    vi.clearAllMocks();
    setCommentContext({ body: '/refresh' });
    mockCollaboratorPermission({ permission: 'write', role_name: 'maintain' });
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'github-token') return 'secret-token';
      if (name === 'minimum-reviewer-permission') return 'admin';
      return '';
    });

    await expect(runReleasePr()).rejects.toThrow('does not meet required `admin` permission');
  });

  it('rejects invalid minimum-reviewer-permission values instead of silently defaulting', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'minimum-reviewer-permission') return 'read';
      return '';
    });

    await expect(runReleasePr()).rejects.toThrow(
      'Input `minimum-reviewer-permission` must be one of admin, maintain, write, or push. Received `read`.',
    );
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it('validates issue_comment PR presence, command body, and github-token', async () => {
    setCommentContext({ body: '/refresh', isPullRequest: false });
    await expect(runReleasePr()).rejects.toThrow('the issue is not a pull request');

    setCommentContext({ body: undefined });
    await expect(runReleasePr()).rejects.toThrow('comment does not contain `/refresh`');

    setCommentContext({ body: 'looks good' });
    await expect(runReleasePr()).rejects.toThrow('comment does not contain `/refresh`');

    setCommentContext({ body: '/refresh' });
    await expect(runReleasePr()).rejects.toThrow('Input `github-token` is required');
  });

  it('uses the authorized payload issue number to scope refresh and ignores comment text', async () => {
    setCommentContext({ body: '/refresh 999', number: 7 });
    setInputs({ 'working-directory': 'packages/app' });
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });

    await runReleasePr();

    expect(helpProbes()).toHaveLength(1);
    expect(mockProbe).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--help'],
      { cwd: 'packages/app', ignoreReturnCode: true },
    );
    expect(executedSteps()).toEqual(OPENED);

    for (const step of OPENED) {
      expect(mockExec).toHaveBeenCalledWith(
        'monochange',
        ['step', step, '--format', 'json', '--refresh', '--pull-request', '7'],
        expect.objectContaining({ cwd: 'packages/app' }),
      );
    }

    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  it('forwards an explicit cohort together with numbered refresh on capable CLIs', async () => {
    setCommentContext({ body: '/refresh', number: 11 });
    setInputs({ cohort: 'backend' });
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockExec.mockResolvedValue(cliOutputWithCohort('backend'));

    await runReleasePr();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      [
        'step',
        'open-release-request',
        '--format',
        'json',
        '--refresh',
        '--pull-request',
        '11',
        '--cohort',
        'backend',
      ],
      expect.objectContaining({ cwd: '.' }),
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', 'backend');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['string', '42'],
    ['zero', 0],
    ['negative', -1],
    ['fractional', 1.5],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['unsafe', Number.MAX_SAFE_INTEGER + 1],
  ])('rejects an invalid issue_comment payload issue number (%s)', async (_label, number) => {
    setCommentContext({ body: '/refresh 999', number });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });

    await expect(runReleasePr()).rejects.toThrow(
      /^This workflow was triggered by an authorized pull request comment, but GitHub context\.payload\.issue\.number must be a positive safe integer\.$/,
    );
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockProbe).not.toHaveBeenCalled();
    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  it('authorizes before validating the issue_comment payload issue number', async () => {
    setCommentContext({ body: '/refresh', number: 0 });
    setInputs();
    mockCollaboratorPermission({ permission: 'read', role_name: 'read' });

    await expect(runReleasePr()).rejects.toThrow('does not meet required `maintain` permission');
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockProbe).not.toHaveBeenCalled();
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('accepts an exact --pull-request option advertised on stderr', async () => {
    setCommentContext({ body: '/refresh', number: 5 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 0,
      stderr: [
        'Options:',
        '      --refresh                        Explicitly re-cut an open cut',
        '      --pull-request <PULL_REQUEST>    Pull request to refresh',
        '  -h, --help                           Print help',
      ].join('\n'),
      stdout: [
        'Open or update the hosted release request from prepared release state',
        '',
        'Examples:',
        '  monochange step open-release-request --refresh --pull-request 5',
      ].join('\n'),
    });

    await runReleasePr();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json', '--refresh', '--pull-request', '5'],
      expect.objectContaining({ cwd: '.' }),
    );
  });

  it('parses advertised options that include a short form and comma', async () => {
    setCommentContext({ body: '/refresh', number: 5 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: [
        'Options:',
        '  -r, --refresh                        Explicitly re-cut an open cut',
        '  -p, --pull-request <PULL_REQUEST>    Pull request to refresh',
        '  -h, --help                           Print help',
      ].join('\n'),
    });

    await runReleasePr();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json', '--refresh', '--pull-request', '5'],
      expect.objectContaining({ cwd: '.' }),
    );
  });

  it('ignores prose and example option tokens when parsing capability', async () => {
    setCommentContext({ body: '/refresh', number: 5 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: [
        'Open or update the hosted release request from prepared release state',
        '',
        'Usage: monochange step open-release-request [OPTIONS]',
        '',
        'Options:',
        '      --format <FORMAT>                Output format for the command result',
        '  -h, --help                           Print help',
        '',
        'Examples:',
        '  monochange step open-release-request --refresh --pull-request 5 --cohort backend',
        '',
        'Notes:',
        '  - Prose mentioning --refresh, --pull-request, or --cohort does not advertise options.',
      ].join('\n'),
    });

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #5 with monochange 1\.0\.0: `step open-release-request --help` does not advertise `--refresh`, `--pull-request`\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('requires exact option names and ignores --pull-request lookalikes', async () => {
    setCommentContext({ body: '/refresh', number: 5 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: [
        'Options:',
        '      --refresh                        Explicitly re-cut an open cut',
        '      --cohort <COHORT>                Release cohort to prepare',
        '      --pull-request-id <ID>           Pull request identifier',
        '  -h, --help                           Print help',
        '',
        'Notes:',
        '  - Prose mentioning --pull-request does not advertise the option.',
      ].join('\n'),
    });

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #5 with monochange 1\.0\.0: `step open-release-request --help` does not advertise `--pull-request`\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('requires --refresh as well as --pull-request for numbered refresh', async () => {
    setCommentContext({ body: '/refresh', number: 21 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: [
        'Options:',
        '      --pull-request <PULL_REQUEST>    Pull request to refresh',
        '      --cohort <COHORT>                Release cohort to prepare',
        '      --refresh-all                    Refresh everything',
        '  -h, --help                           Print help',
        '',
        'Examples:',
        '  monochange step open-release-request --refresh --pull-request 21 --cohort backend',
      ].join('\n'),
    });

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #21 with monochange 1\.0\.0: `step open-release-request --help` does not advertise `--refresh`\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('requires --cohort when an explicit cohort is configured', async () => {
    setCommentContext({ body: '/refresh', number: 11 });
    setInputs({ cohort: 'backend' });
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: [
        'Options:',
        '      --refresh                        Explicitly re-cut an open cut',
        '      --pull-request <PULL_REQUEST>    Pull request to refresh',
        '      --cohort-id <COHORT_ID>          Cohort identifier',
        '  -h, --help                           Print help',
        '',
        'Notes:',
        '  - Mentioning --cohort in prose does not advertise the option.',
      ].join('\n'),
    });

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #11 with monochange 1\.0\.0: `step open-release-request --help` does not advertise `--cohort`\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>` and `--cohort <id>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  it('does not treat a --refresh lookalike as legacy refresh support', async () => {
    setCommentContext({ body: '/refresh', number: 5 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: [
        'Options:',
        '      --refresh-all                    Refresh everything',
        '      --format <FORMAT>                Output format for the command result',
        '  -h, --help                           Print help',
        '',
        'Examples:',
        '  monochange step open-release-request --refresh --pull-request 5',
      ].join('\n'),
    });

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #5 with monochange 1\.0\.0: `step open-release-request --help` does not advertise `--refresh`, `--pull-request`\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('allows the legacy unnumbered refresh only when help confirms --refresh alone', async () => {
    setCommentContext({ body: '/refresh', number: 21 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({ exitCode: 0, stderr: '', stdout: LEGACY_HELP });

    await runReleasePr();

    expect(helpProbes()).toHaveLength(1);
    expect(executedSteps()).toEqual(OPENED);
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json', '--refresh'],
      expect.objectContaining({ cwd: '.' }),
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
  });

  it('refuses legacy unnumbered refresh when an explicit cohort is set', async () => {
    setCommentContext({ body: '/refresh', number: 21 });
    setInputs({ cohort: 'backend' });
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({ exitCode: 0, stderr: '', stdout: LEGACY_HELP });

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #21 with monochange 1\.0\.0: `step open-release-request --help` does not advertise `--pull-request`, `--cohort`\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>` and `--cohort <id>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  it('refuses unscoped refresh when help advertises --cohort without --pull-request', async () => {
    setCommentContext({ body: '/refresh', number: 21 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 0,
      stderr: '',
      stdout: [
        'Options:',
        '      --refresh                        Explicitly re-cut an open cut',
        '      --cohort <COHORT>                Release cohort to prepare',
        '  -h, --help                           Print help',
        '',
        'Examples:',
        '  monochange step open-release-request --refresh --pull-request 21 --cohort backend',
      ].join('\n'),
    });

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #21 with monochange 1\.0\.0: `step open-release-request --help` does not advertise `--pull-request`\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('does not run refresh when the help probe fails even if output mentions flags', async () => {
    setCommentContext({ body: '/refresh', number: 21 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockResolvedValue({
      exitCode: 2,
      stderr: 'help failed',
      stdout: '      --refresh\n      --pull-request <NUMBER>',
    });

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #21 with monochange 1\.0\.0: `step open-release-request --help` exited with code 2\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  it.each([
    ['Error', new Error('spawn failed')],
    ['plain string', 'spawn failed'],
  ])('does not run refresh when the help probe rejects with %s', async (_label, rejection) => {
    setCommentContext({ body: '/refresh', number: 21 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockProbe.mockRejectedValue(rejection);

    await expect(runReleasePr()).rejects.toThrow(
      /^Cannot scope authorized `\/refresh` refresh for pull request #21 with monochange 1\.0\.0: `step open-release-request --help` failed: spawn failed\. Upgrade monochange to a release that supports `step open-release-request --refresh --pull-request <n>`\. Refusing to fall back to an unscoped refresh\.$/,
    );
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  it('does not retry or fall back after the numbered refresh command fails', async () => {
    setCommentContext({ body: '/refresh', number: 42 });
    setInputs();
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });
    mockExec.mockRejectedValue(new Error('numbered refresh failed'));

    await expect(runReleasePr()).rejects.toThrow('numbered refresh failed');
    expect(helpProbes()).toHaveLength(1);
    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'prepare-release', '--format', 'json', '--refresh', '--pull-request', '42'],
      expect.any(Object),
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });

  it('probes capability but never runs the mutating command on an authorized comment dry-run', async () => {
    setCommentContext({ body: '/refresh', number: 17 });
    setInputs({ 'dry-run': 'true' });
    mockCollaboratorPermission({ permission: 'admin', role_name: 'admin' });

    await runReleasePr();

    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.setSecret).not.toHaveBeenCalled();
    expect(mockCore.info).toHaveBeenCalledWith(
      expect.stringContaining('--refresh --pull-request 17'),
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
  });
});
