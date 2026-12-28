import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as core from '@actions/core';

import { runOpenReleaseRequest } from './index';

vi.mock('@actions/core');
vi.mock('../../shared/exec', () => ({ execRequired: vi.fn() }));
vi.mock('../../shared/monochange-cli', () => ({ resolveMonochange: vi.fn() }));

import { execRequired } from '../../shared/exec';
import { resolveMonochange } from '../../shared/monochange-cli';

const mockCore = vi.mocked(core);
const mockExec = vi.mocked(execRequired);
const mockResolve = vi.mocked(resolveMonochange);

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

/** The last value of every output. */
function outputs(): Record<string, unknown> {
  return Object.fromEntries(mockCore.setOutput.mock.calls);
}

describe('runOpenReleaseRequest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCore.getInput.mockReturnValue('');
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });
    mockExec.mockResolvedValue(cliOutput('rolling'));
  });

  it('runs open-release-request and exposes outputs', async () => {
    await runOpenReleaseRequest();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json'],
      { cwd: '.' },
    );
    expect(outputs()).toEqual({
      'base-branch': 'main',
      'head-branch': 'monochange/release/release',
      json: JSON.stringify(JSON.parse(cliOutput('rolling'))),
      'release-request-number': '',
      'release-request-url': '',
      result: 'success',
    });
  });

  it('reads the pull request that a newer CLI just opened', async () => {
    mockExec.mockResolvedValue(cliOutput('handwritten-new-request'));

    await runOpenReleaseRequest();

    expect(outputs()).toMatchObject({
      'release-request-number': '42',
      'release-request-url': 'https://github.com/acme/cohorts/pull/42',
    });
  });

  it('reads the pull request of a cut that is already open', async () => {
    mockExec.mockResolvedValue(cliOutput('open-cut'));

    await runOpenReleaseRequest();

    expect(outputs()).toMatchObject({
      'base-branch': 'release/v1.1.0',
      'head-branch': 'monochange/release/v1.1.0',
      'release-request-number': '1',
      'release-request-url': 'https://github.com/acme/cohorts/pull/1',
      result: 'success',
    });
  });

  it('reports a skip when a merged cut has no tag yet', async () => {
    mockExec.mockResolvedValue(cliOutput('untagged-cut'));

    await runOpenReleaseRequest();

    expect(outputs()).toMatchObject({
      'base-branch': '',
      'head-branch': '',
      'release-request-number': '',
      'release-request-url': '',
      result: 'skipped',
    });
    expect(mockCore.warning).toHaveBeenCalledWith(
      expect.stringContaining('No release request was opened'),
    );
  });

  it('supports dry-run without passing credentials', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'github-token') return 'token';
      if (name === 'dry-run') return 'true';
      return '';
    });

    await runOpenReleaseRequest();

    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.exportVariable).not.toHaveBeenCalled();
    expect(mockCore.setSecret).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
  });

  it('outputs empty metadata when parsed output is not an object', async () => {
    mockExec.mockResolvedValue('not json');

    await runOpenReleaseRequest();

    expect(mockCore.setOutput).toHaveBeenCalledWith('json', 'null');
    expect(mockCore.setOutput).toHaveBeenCalledWith('head-branch', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-request-number', '');
  });

  it('masks the token and passes it only to the CLI', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'github-token' ? 'token' : ''));

    await runOpenReleaseRequest();

    expect(mockCore.setSecret).toHaveBeenCalledWith('token');
    expect(mockCore.exportVariable).not.toHaveBeenCalled();
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-release-request', '--format', 'json'],
      { cwd: '.', env: expect.objectContaining({ GITHUB_TOKEN: 'token' }) },
    );
  });
});
