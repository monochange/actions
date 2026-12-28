import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as core from '@actions/core';
import * as github from '../../shared/github';

import { runPostMergeRelease } from './index';

vi.mock('@actions/core');

vi.mock('../../shared/github', () => ({
  context: {
    payload: {},
  },
}));

vi.mock('../../shared/cli-environment', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  defaultGitIdentity: vi.fn().mockResolvedValue({ GIT_AUTHOR_NAME: 'bot' }),
}));

vi.mock('../../shared/exec', () => ({
  exec: vi.fn(),
  execRequired: vi.fn(),
}));

vi.mock('../../shared/json', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  parseMixedOutput: vi.fn(),
}));

vi.mock('../../shared/monochange-cli', () => ({
  resolveMonochange: vi.fn(),
}));

import { defaultGitIdentity } from '../../shared/cli-environment';
import { exec, execRequired } from '../../shared/exec';
import { parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';

const mockExec = vi.mocked(execRequired);
const mockExecRaw = vi.mocked(exec);
const mockResolve = vi.mocked(resolveMonochange);
const mockParse = vi.mocked(parseMixedOutput);
const mockCore = vi.mocked(core);
const mockGithub = vi.mocked(github);

function mockRawPublishRefSupport(options?: {
  gitExitCode?: number;
  headCommit?: string;
  publishPackagesHelpExitCode?: number;
  publishPackagesHelpHasFrom?: boolean;
  publishReleaseHelpExitCode?: number;
  publishReleaseHelpHasFromRef?: boolean;
  refCommit?: string;
}): void {
  const {
    gitExitCode = 0,
    headCommit = 'abc1234',
    publishPackagesHelpExitCode = 0,
    publishPackagesHelpHasFrom = true,
    publishReleaseHelpExitCode = 0,
    publishReleaseHelpHasFromRef = true,
    refCommit = 'abc1234',
  } = options ?? {};

  mockExecRaw.mockImplementation(async (command, args) => {
    if (command === 'monochange' && args.includes('--help')) {
      if (args[1] === 'publish-packages') {
        return {
          exitCode: publishPackagesHelpExitCode,
          stderr: '',
          stdout: publishPackagesHelpHasFrom
            ? '      --from <FROM>  Git ref\n'
            : '      --format <FORMAT>\n',
        };
      }

      if (args[1] === 'publish-release') {
        return {
          exitCode: publishReleaseHelpExitCode,
          stderr: '',
          stdout: publishReleaseHelpHasFromRef
            ? '      --from-ref <FROM-REF>  Git ref\n'
            : '      --format <FORMAT>\n',
        };
      }
    }

    if (command === 'git') {
      return {
        exitCode: gitExitCode,
        stderr: '',
        stdout: args[2] === 'HEAD^{commit}' ? headCommit : refCommit,
      };
    }

    return { exitCode: 1, stderr: 'unexpected command', stdout: '' };
  });
}

describe('runPostMergeRelease', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(mockGithub.context, { payload: {} });
    mockCore.getInput.mockReturnValue('');
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });
    mockExec.mockResolvedValue('');
    mockExecRaw.mockResolvedValue({ exitCode: 1, stderr: '', stdout: '' });
    mockParse.mockReturnValue({ version: '1.0.0' });
  });

  it('detects release record, tags, and publishes', async () => {
    mockParse.mockReturnValue({ record: { version: '1.0.0' }, version: '1.0.0' });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'release-record',
      '--from',
      'HEAD',
      '--format',
      'json',
      '--progress-format',
      'json',
    ]);
    expect(mockExec).toHaveBeenCalledWith('monochange', ['step', 'tag-release', '--from', 'HEAD']);
    expect(mockExec).toHaveBeenCalledWith('monochange', ['step', 'publish-release']);
    expect(mockExec).not.toHaveBeenCalledWith(
      'monochange',
      expect.arrayContaining(['publish-packages']),
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('tagged', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith('published', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
  });

  it('publishes packages when publish-packages is enabled and forwards its flags', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'publish-packages') return 'true';
      if (name === 'package') return 'pkg';
      if (name === 'group') return 'grp';
      if (name === 'ecosystem') return 'cargo';
      if (name === 'resume') return 'previous.json';
      if (name === 'all') return 'true';
      if (name === 'stream-output') return 'true';
      if (name === 'output') return 'result.json';
      if (name === 'format') return 'json-min';
      return '';
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'publish-packages',
      '--output',
      'result.json',
      '--format',
      'json-min',
      '--package',
      'pkg',
      '--group',
      'grp',
      '--ecosystem',
      'cargo',
      '--resume',
      'previous.json',
      '--all',
      '--stream-output',
    ]);
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith('published', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'true');
  });

  it('fails when publish-packages fails after the provider release was published', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'publish-packages' ? 'true' : ''));
    mockExec.mockImplementation(async (_cmd, args) => {
      if (args[0] === 'step' && args[1] === 'publish-packages') {
        throw new Error('registry rejected');
      }

      return '';
    });

    await expect(runPostMergeRelease()).rejects.toThrow('registry rejected');

    expect(mockCore.warning).toHaveBeenCalledWith('publish-packages failed: registry rejected');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'failed');
    expect(mockExec).toHaveBeenCalledTimes(4);
  });

  it('handles non-Error publish-packages failures', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'publish-packages' ? 'true' : ''));
    mockExec.mockImplementation(async (_cmd, args) => {
      if (args[0] === 'step' && args[1] === 'publish-packages') {
        return Promise.reject('retry later');
      }

      return '';
    });

    await expect(runPostMergeRelease()).rejects.toThrow('retry later');
    expect(mockCore.warning).toHaveBeenCalledWith('publish-packages failed: retry later');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'failed');
  });

  it('logs debug info and redacts github-token', async () => {
    mockCore.getInput.mockImplementation((name: string) => {
      if (name === 'debug') return 'true';
      if (name === 'github-token') return 'secret-tok';
      return '';
    });
    mockParse.mockReturnValue({ version: '1.0.0' });

    await runPostMergeRelease();

    expect(mockCore.setSecret).toHaveBeenCalledWith('secret-tok');
    expect(mockCore.info).toHaveBeenCalledWith(expect.stringContaining('[redacted]'));
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'publish-release'],
      expect.objectContaining({
        env: expect.objectContaining({ GITHUB_TOKEN: 'secret-tok' }),
      }),
    );

    vi.clearAllMocks();
    mockCore.getInput.mockImplementation((name: string) => (name === 'debug' ? 'true' : ''));
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });
    mockExec.mockResolvedValue('');
    mockParse.mockReturnValue({ version: '1.0.0' });

    await runPostMergeRelease();
    expect(mockCore.info).toHaveBeenCalledWith(expect.stringContaining('"githubToken": ""'));
  });

  it('uses an explicit non-HEAD ref for record, tag, and provider release', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'ref' ? 'origin/main' : ''));

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'release-record',
      '--from',
      'origin/main',
      '--format',
      'json',
      '--progress-format',
      'json',
    ]);
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'tag-release',
      '--from',
      'origin/main',
    ]);
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'publish-release',
      '--from-ref',
      'origin/main',
    ]);
    expect(mockExecRaw).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
  });

  it('uses the same non-HEAD ref for package publishing after preflight', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      if (name === 'package') return 'pkg';
      if (name === 'group') return 'grp';
      if (name === 'ecosystem') return 'cargo';
      if (name === 'resume') return 'previous.json';
      if (name === 'all') return 'true';
      if (name === 'stream-output') return 'true';
      if (name === 'output') return 'result.json';
      if (name === 'format') return 'json-min';
      return '';
    });
    mockRawPublishRefSupport();

    await runPostMergeRelease();

    expect(mockExecRaw).toHaveBeenCalledWith('monochange', ['step', 'publish-packages', '--help'], {
      cwd: '.',
      ignoreReturnCode: true,
    });
    expect(mockExecRaw).toHaveBeenCalledWith('monochange', ['step', 'publish-release', '--help'], {
      cwd: '.',
      ignoreReturnCode: true,
    });
    expect(mockExecRaw).toHaveBeenCalledWith(
      'git',
      ['rev-parse', '--verify', 'origin/main^{commit}'],
      { cwd: '.', ignoreReturnCode: true },
    );
    expect(mockExecRaw).toHaveBeenCalledWith('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
      cwd: '.',
      ignoreReturnCode: true,
    });
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'release-record',
      '--from',
      'origin/main',
      '--format',
      'json',
      '--progress-format',
      'json',
    ]);
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'tag-release',
      '--from',
      'origin/main',
    ]);
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'publish-release',
      '--from-ref',
      'origin/main',
    ]);
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'publish-packages',
      '--output',
      'result.json',
      '--format',
      'json-min',
      '--from',
      'origin/main',
      '--package',
      'pkg',
      '--group',
      'grp',
      '--ecosystem',
      'cargo',
      '--resume',
      'previous.json',
      '--all',
      '--stream-output',
    ]);
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'true');
  });

  it('fails before tagging or provider publishing when CLI lacks publish-packages --from', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      return '';
    });
    mockRawPublishRefSupport({ publishPackagesHelpHasFrom: false });

    await expect(runPostMergeRelease()).rejects.toThrow('Upgrade monochange');

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'release-record',
      '--from',
      'origin/main',
      '--format',
      'json',
      '--progress-format',
      'json',
    ]);
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('tagged', 'true');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('release-published', 'true');
  });

  it('fails before tagging or provider publishing when CLI lacks publish-release --from-ref', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      return '';
    });
    mockRawPublishRefSupport({ publishReleaseHelpHasFromRef: false });

    await expect(runPostMergeRelease()).rejects.toThrow(
      'does not support `step publish-release --from-ref <ref>`',
    );

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('tagged', 'true');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('release-published', 'true');
  });

  it('fails before tagging when checkout HEAD does not match the requested ref', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      return '';
    });
    mockRawPublishRefSupport({ headCommit: 'bbbbbbb', refCommit: 'aaaaaaa' });

    await expect(runPostMergeRelease()).rejects.toThrow(
      'Check out `origin/main` first (for example with actions/checkout using ref: origin/main)',
    );

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('tagged', 'true');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('release-published', 'true');
  });

  it('preserves skipped output for synced records on a non-HEAD ref with package publishing', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      return '';
    });
    mockParse.mockReturnValue({ synced_from_commit: 'abc1234', version: '1.0.0' });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockExecRaw).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
  });

  it('preserves skipped output for absent records on a non-HEAD ref with package publishing', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      return '';
    });
    mockExec.mockRejectedValueOnce(
      new Error(
        JSON.stringify({
          event: 'diagnostic',
          code: 'release.record_failed',
          summary: 'no monochange release record found in first-parent ancestry from `origin/main`',
        }),
      ),
    );

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockExecRaw).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
  });

  it('logs accurate non-HEAD commands for dry-run without running preflight', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      if (name === 'package') return 'pkg';
      if (name === 'dry-run') return 'true';
      return '';
    });

    await runPostMergeRelease();

    expect(mockExec).not.toHaveBeenCalled();
    expect(mockExecRaw).not.toHaveBeenCalled();
    expect(mockCore.info).toHaveBeenCalledWith(
      'Dry-run: would run `monochange step release-record --from origin/main --format json --progress-format json`',
    );
    expect(mockCore.info).toHaveBeenCalledWith(
      'Dry-run: would run `monochange step tag-release --from origin/main`',
    );
    expect(mockCore.info).toHaveBeenCalledWith(
      'Dry-run: would run `monochange step publish-release --from-ref origin/main`',
    );
    expect(mockCore.info).toHaveBeenCalledWith(
      'Dry-run: would run `monochange step publish-packages --output .monochange/publish-result.json --format json --from origin/main --package pkg`',
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
  });

  it.each([
    new Error('{"event":"diagnostic","code":"release.record_failed","summary":"invalid record"}'),
    'unexpected failure',
  ])('propagates record errors before publishing (%s)', async (error) => {
    mockExec.mockRejectedValueOnce(error);
    await expect(runPostMergeRelease()).rejects.toBe(error);
    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
  });

  it('rejects unreadable record output before tagging', async () => {
    mockParse.mockReturnValue(undefined);
    await expect(runPostMergeRelease()).rejects.toThrow('Malformed release record');
    expect(mockExec).toHaveBeenCalledTimes(1);
  });

  it('skips when no release record found', async () => {
    mockParse.mockReturnValue(null);

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledTimes(1); // only release-record
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
  });

  it('fails without running follow-on sync or open-next-cut when publish-release fails', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'sync-release') return 'true';
      if (name === 'open-next-cut') return 'true';
      return '';
    });
    mockExec.mockImplementation(async (_cmd, args) => {
      if (args[0] === 'step' && args[1] === 'publish-release') {
        throw new Error('publish failed');
      }

      return '';
    });

    await expect(runPostMergeRelease()).rejects.toThrow('publish failed');

    expect(mockCore.setOutput).toHaveBeenCalledWith('published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'failed');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'success');
    expect(mockCore.warning).toHaveBeenCalledWith('publish-release failed: publish failed');
    expect(mockExec).toHaveBeenCalledTimes(3); // release-record, tag-release, publish-release only
    expect(mockExec).not.toHaveBeenCalledWith('git', expect.anything());
    expect(mockExec).not.toHaveBeenCalledWith(
      'monochange',
      expect.arrayContaining(['open-sync-request']),
      expect.anything(),
    );
    expect(mockExec).not.toHaveBeenCalledWith(
      'monochange',
      expect.arrayContaining(['prepare-release']),
      expect.anything(),
    );
  });

  it('warns and does not forward the deprecated target-branch input', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'target-branch') return 'release';
      return '';
    });

    await runPostMergeRelease();

    expect(mockCore.warning).toHaveBeenCalledWith(
      'Input `target-branch` is deprecated and ignored: monochange release-record and tag-release do not accept a branch option.',
    );
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'release-record',
      '--from',
      'HEAD',
      '--format',
      'json',
      '--progress-format',
      'json',
    ]);
    expect(mockExec).toHaveBeenCalledWith('monochange', ['step', 'tag-release', '--from', 'HEAD']);
    expect(mockExec).not.toHaveBeenCalledWith('monochange', expect.arrayContaining(['--branch']));
  });

  it('handles non-Error thrown during publish-release and fails without follow-on steps', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'sync-release') return 'true';
      return '';
    });
    mockExec.mockImplementation(async (_cmd, args) => {
      if (args[0] === 'step' && args[1] === 'publish-release') {
        return Promise.reject('plain string error');
      }
      return '';
    });

    await expect(runPostMergeRelease()).rejects.toThrow('plain string error');

    expect(mockCore.setOutput).toHaveBeenCalledWith('published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'failed');
    expect(mockCore.warning).toHaveBeenCalledWith('publish-release failed: plain string error');
    expect(mockExec).toHaveBeenCalledTimes(3);
  });

  it('outputs dry-run values without running commands', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'dry-run') return 'true';
      return '';
    });

    await runPostMergeRelease();

    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('published', 'false');
    expect(mockCore.info).not.toHaveBeenCalledWith(expect.stringContaining('open-sync-request'));
    expect(mockCore.info).not.toHaveBeenCalledWith(expect.stringContaining('prepare-release'));

    vi.clearAllMocks();
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'dry-run') return 'true';
      if (name === 'publish-packages') return 'true';
      if (name === 'sync-release') return 'true';
      if (name === 'open-next-cut') return 'true';
      return '';
    });
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });

    await runPostMergeRelease();

    expect(mockExec).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
    expect(mockCore.info).toHaveBeenCalledWith(
      expect.stringContaining('monochange step publish-packages'),
    );
    expect(mockCore.info).toHaveBeenCalledWith(expect.stringContaining('open-sync-request'));
    expect(mockCore.info).toHaveBeenCalledWith(expect.stringContaining('prepare-release'));
  });

  it('skips synced bookkeeping commits for both flat and ReleaseRecordDiscovery JSON shapes', async () => {
    mockParse.mockReturnValue({
      synced_from_commit: 'abc1234',
      version: '1.0.0',
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tagged', 'false');

    vi.clearAllMocks();
    mockCore.getInput.mockReturnValue('');
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });
    mockExec.mockResolvedValue('');
    mockParse.mockReturnValue({
      distance: 0,
      input_ref: 'HEAD',
      record: {
        synced_from_commit: 'def5678',
      },
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tagged', 'false');
  });

  it('runs single open-sync-request and open-next-cut from clean default-branch worktrees', async () => {
    Object.assign(mockGithub.context, {
      payload: {
        repository: {
          default_branch: 'trunk',
        },
      },
    });
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'base-branch') return 'main';
      if (name === 'sync-release') return 'true';
      if (name === 'open-next-cut') return 'true';
      return '';
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith('git', [
      'fetch',
      'origin',
      '+refs/heads/trunk:refs/remotes/origin/trunk',
    ]);

    const worktreeAddCalls = mockExec.mock.calls.filter(
      ([cmd, args]) => cmd === 'git' && args[0] === 'worktree' && args[1] === 'add',
    );
    expect(worktreeAddCalls).toHaveLength(1);
    expect(worktreeAddCalls[0]?.[1]).toEqual([
      'worktree',
      'add',
      '--force',
      '--detach',
      expect.stringContaining('monochange-post-merge-'),
      'refs/remotes/origin/trunk',
    ]);

    const sharedWorktreeDir = worktreeAddCalls[0]?.[1]?.[4];
    const withIdentity = {
      cwd: sharedWorktreeDir,
      env: expect.objectContaining({ GIT_AUTHOR_NAME: 'bot' }),
    };

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-sync-request', '--format', 'json'],
      withIdentity,
    );
    expect(mockExec).toHaveBeenCalledWith('git', ['reset', '--hard', 'refs/remotes/origin/trunk'], {
      cwd: sharedWorktreeDir,
    });
    expect(mockExec).toHaveBeenCalledWith('git', ['clean', '-fdx'], { cwd: sharedWorktreeDir });
    expect(mockExec).not.toHaveBeenCalledWith(
      'monochange',
      ['step', 'sync-release', '--format', 'json'],
      expect.anything(),
    );
    for (const step of ['prepare-release', 'commit-release', 'open-release-request']) {
      expect(mockExec).toHaveBeenCalledWith(
        'monochange',
        ['step', step, '--format', 'json'],
        withIdentity,
      );
    }

    const worktreeRemoveCalls = mockExecRaw.mock.calls.filter(
      ([cmd, args]) => cmd === 'git' && args[0] === 'worktree' && args[1] === 'remove',
    );
    expect(worktreeRemoveCalls).toHaveLength(1);
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
  });

  it('resolves default branch via explicit base-branch, git origin/HEAD, and fallback main', async () => {
    // 1. Explicit non-main base-branch
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'base-branch') return 'develop';
      if (name === 'sync-release') return 'true';
      return '';
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith('git', [
      'fetch',
      'origin',
      '+refs/heads/develop:refs/remotes/origin/develop',
    ]);

    // 2. git symbolic-ref origin/HEAD
    vi.clearAllMocks();
    Object.assign(mockGithub.context, { payload: {} });
    mockCore.getInput.mockImplementation((name) => (name === 'sync-release' ? 'true' : ''));
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });
    mockExec.mockResolvedValue('');
    mockParse.mockReturnValue({ version: '1.0.0' });
    mockExecRaw.mockImplementation(async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { exitCode: 0, stderr: '', stdout: 'origin/master\n' };
      }
      return { exitCode: 0, stderr: '', stdout: '' };
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith('git', [
      'fetch',
      'origin',
      '+refs/heads/master:refs/remotes/origin/master',
    ]);

    // 3. git symbolic-ref returns unexpected ref -> fallback to main
    vi.clearAllMocks();
    Object.assign(mockGithub.context, { payload: {} });
    mockCore.getInput.mockImplementation((name) => (name === 'sync-release' ? 'true' : ''));
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });
    mockExec.mockResolvedValue('');
    mockParse.mockReturnValue({ version: '1.0.0' });
    mockExecRaw.mockResolvedValue({ exitCode: 0, stderr: '', stdout: 'HEAD\n' });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith('git', [
      'fetch',
      'origin',
      '+refs/heads/main:refs/remotes/origin/main',
    ]);
  });

  it('succeeds without a warning when the next cut has nothing to release', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'open-next-cut' ? 'true' : ''));
    mockExec.mockImplementation(async (_cmd, args) => {
      if (args[1] === 'prepare-release') {
        throw new Error('no markdown changesets found');
      }

      return '';
    });

    await runPostMergeRelease();

    expect(mockCore.info).toHaveBeenCalledWith('Nothing to release: no markdown changesets found');
    expect(mockCore.warning).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
  });

  it('warns when the next cut is skipped because a merged cut has no tag yet', async () => {
    const skipped = readFileSync(
      new URL('../../shared/fixtures/open-release-request/untagged-cut.json', import.meta.url),
      'utf8',
    );
    mockCore.getInput.mockImplementation((name) => (name === 'open-next-cut' ? 'true' : ''));
    mockExec.mockImplementation(async (_cmd, args) =>
      args[1] === 'commit-release' ? skipped : '{}',
    );
    mockParse.mockImplementation((text) => JSON.parse(text) as unknown);

    await runPostMergeRelease();

    expect(mockCore.warning).toHaveBeenCalledTimes(1);
    expect(mockCore.warning).toHaveBeenCalledWith(
      expect.stringContaining('No release request was opened'),
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
  });

  it.each([
    ['an error', new Error('push rejected')],
    ['another value', 'push rejected'],
  ])('warns when the next cut fails with %s and cleans up', async (_label, failure) => {
    mockCore.getInput.mockImplementation((name) => (name === 'open-next-cut' ? 'true' : ''));
    mockExec.mockImplementation(async (_cmd, args) =>
      args[1] === 'prepare-release' ? Promise.reject(failure) : '',
    );

    await runPostMergeRelease();

    expect(mockCore.warning).toHaveBeenCalledWith(
      'open-next-cut failed after the release was published: push rejected',
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
    expect(mockExecRaw).toHaveBeenCalledWith(
      'git',
      ['worktree', 'remove', '--force', expect.any(String)],
      { ignoreReturnCode: true },
    );
  });

  it.each([
    { expected: ['--cohort', 'web'], help: '', record: { cohort: 'web' } },
    {
      expected: ['--cohort', 'default'],
      help: '      --cohort <COHORT>  Release cohort\n',
      record: {},
    },
    { expected: [], help: '      --from <FROM>  Git ref\n', record: {} },
  ])('opens the next cut with $expected', async ({ expected, help, record }) => {
    mockCore.getInput.mockImplementation((name) => (name === 'open-next-cut' ? 'true' : ''));
    mockParse.mockReturnValue(record);
    mockExecRaw.mockResolvedValue({ exitCode: 0, stderr: '', stdout: help });

    await runPostMergeRelease();

    for (const step of ['prepare-release', 'commit-release', 'open-release-request']) {
      expect(mockExec).toHaveBeenCalledWith(
        'monochange',
        ['step', step, '--format', 'json', ...expected],
        expect.anything(),
      );
    }
  });

  it('leaves a configured git identity alone', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'sync-release' ? 'true' : ''));
    vi.mocked(defaultGitIdentity).mockResolvedValueOnce({});

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'open-sync-request', '--format', 'json'],
      { cwd: expect.any(String) },
    );
  });

  it('filters by named cohort and emits the record cohort and tagged target map', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'web-2_api' : ''));
    mockParse.mockReturnValue({
      distance: 0,
      input_ref: 'HEAD',
      record: {
        cohort: 'web-2_api',
        release_targets: [
          { id: 'web-api', release: true, tag: true, tag_name: 'web-api@1.2.3' },
          { id: 'web-docs', release: true, tag: false },
          { id: 'web-internal', release: false, tag: true, tag_name: 'web-internal@1.2.3' },
          { id: '__proto__', release: true, tag: true, tag_name: '__proto__@1.2.3' },
        ],
      },
      record_commit: 'def5678',
      resolved_commit: 'abc1234',
    });

    await runPostMergeRelease();

    const expectedTags = Object.fromEntries([
      ['web-api', 'web-api@1.2.3'],
      ['web-internal', 'web-internal@1.2.3'],
      ['__proto__', '__proto__@1.2.3'],
    ]);

    expect(mockExec).toHaveBeenCalledWith('monochange', ['step', 'tag-release', '--from', 'HEAD']);
    expect(mockExec).toHaveBeenCalledWith('monochange', ['step', 'publish-release']);
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', 'web-2_api');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', JSON.stringify(expectedTags));

    const tagsOutput = mockCore.setOutput.mock.calls.find(([name]) => name === 'tags')?.[1];
    const parsedTags: unknown = JSON.parse(String(tagsOutput));

    expect(parsedTags).toBeTypeOf('object');
    expect(Object.hasOwn(parsedTags as object, '__proto__')).toBe(true);
  });

  it('reports default for flat records that omit cohort and includes tagged targets only', async () => {
    mockParse.mockReturnValue({
      release_targets: [
        { id: 'pkg-a', release: true, tag: true, tag_name: 'pkg-a@1.0.0' },
        { id: 'pkg-b', release: true, tag: false, tag_name: 'pkg-b@1.0.0' },
      ],
      version: '1.0.0',
    });

    await runPostMergeRelease();

    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', 'default');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{"pkg-a":"pkg-a@1.0.0"}');
  });

  it('allows an explicit default cohort filter to match older records', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'default' : ''));
    mockParse.mockReturnValue({
      record: { version: '1.0.0' },
      version: '1.0.0',
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledWith('monochange', ['step', 'tag-release', '--from', 'HEAD']);
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', 'default');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
  });

  it('skips before preflight, tagging, or publishing when the requested cohort does not match', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'cohort') return 'api';
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      return '';
    });
    mockParse.mockReturnValue({
      record: {
        cohort: 'web',
        release_targets: [{ id: 'web-api', tag: true, tag_name: 'web-api@1.2.3' }],
      },
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockExec).toHaveBeenCalledWith('monochange', [
      'step',
      'release-record',
      '--from',
      'origin/main',
      '--format',
      'json',
      '--progress-format',
      'json',
    ]);
    expect(mockExecRaw).not.toHaveBeenCalled();
    expect(mockCore.info).toHaveBeenCalledWith(
      'Release record cohort `web` does not match requested cohort `api`. Skipping tagging and publishing.',
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tagged', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
  });

  it('never uses the supplied cohort or a top-level wrapper cohort as record identity', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'web' : ''));
    mockParse.mockReturnValue({
      cohort: 'web',
      record: {
        release_targets: [{ id: 'pkg-a', tag: true, tag_name: 'pkg-a@1.0.0' }],
      },
      version: '1.0.0',
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('cohort', 'web');
  });

  it('skips synced records before emitting a deployable cohort or tag map', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'web' : ''));
    mockParse.mockReturnValue({
      distance: 0,
      input_ref: 'HEAD',
      record: {
        cohort: 'web',
        release_targets: [{ id: 'pkg-a', tag: true, tag_name: 'pkg-a@1.0.0' }],
        synced_from_commit: 'def5678',
      },
    });

    await runPostMergeRelease();

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tagged', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
  });

  it.each([
    ['non-string cohort', { record: { cohort: 42 } }],
    ['blank cohort', { record: { cohort: '   ' } }],
    ['uppercase cohort', { record: { cohort: 'Web' } }],
    ['whitespace-padded cohort', { record: { cohort: ' web ' } }],
    ['malformed double separator', { record: { cohort: 'web--api' } }],
    ['malformed trailing separator', { record: { cohort: 'web-' } }],
    ['reserved default cohort', { record: { cohort: 'default' } }],
    ['reserved all cohort', { record: { cohort: 'all' } }],
    ['reserved release cohort', { record: { cohort: 'release' } }],
    ['malformed flat cohort', { cohort: 'web api' }],
    ['non-object wrapper record', { record: null }],
    ['array wrapper record', { record: [] }],
    [
      'non-boolean target tag',
      {
        record: {
          cohort: 'web',
          release_targets: [{ id: 'pkg-a', tag: 'yes', tag_name: 'pkg-a@1.0.0' }],
        },
      },
    ],
    [
      'tagged target without tag name',
      {
        record: {
          cohort: 'web',
          release_targets: [{ id: 'pkg-a', tag: true, tag_name: '  ' }],
        },
      },
    ],
  ])(
    'rejects malformed release record cohort metadata (%s) before side effects',
    async (_label, value) => {
      mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'web' : ''));
      mockParse.mockReturnValue(value);

      await expect(runPostMergeRelease()).rejects.toThrow('Malformed release record');

      expect(mockExec).toHaveBeenCalledTimes(1);
      expect(mockExec).not.toHaveBeenCalledWith(
        'monochange',
        expect.arrayContaining(['tag-release']),
      );
      expect(mockExec).not.toHaveBeenCalledWith(
        'monochange',
        expect.arrayContaining(['publish-release']),
      );
      expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
      expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
      expect(mockCore.setOutput).not.toHaveBeenCalledWith('tagged', 'true');
    },
  );

  it.each([
    ['array record', ['non-record-array']],
    ['string record', 'not-a-record'],
    ['number record', 42],
    ['zero record', 0],
    ['boolean record', false],
    ['empty string record', ''],
  ])('rejects non-object release record (%s) before side effects', async (_label, value) => {
    mockParse.mockReturnValue(value);

    await expect(runPostMergeRelease()).rejects.toThrow(
      'Malformed release record: expected an object.',
    );

    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockExec).not.toHaveBeenCalledWith(
      'monochange',
      expect.arrayContaining(['tag-release']),
    );
    expect(mockExec).not.toHaveBeenCalledWith(
      'monochange',
      expect.arrayContaining(['publish-release']),
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('tagged', 'true');
  });

  it.each(['Web', ' web ', ' ', 'web--api', '-web', 'web-', 'all', 'release', 'web api'])(
    'rejects malformed cohort filter %j before any CLI command',
    async (value) => {
      mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? value : ''));

      await expect(runPostMergeRelease()).rejects.toThrow('Malformed `cohort` input');

      expect(mockResolve).not.toHaveBeenCalled();
      expect(mockExec).not.toHaveBeenCalled();
      expect(mockExecRaw).not.toHaveBeenCalled();
      expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
      expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
    },
  );

  it('validates malformed release metadata before non-HEAD package preflight', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'cohort') return 'web';
      if (name === 'ref') return 'origin/main';
      if (name === 'publish-packages') return 'true';
      return '';
    });
    mockParse.mockReturnValue({
      record: {
        cohort: 'web',
        release_targets: [{ id: 'pkg-a', tag: true, tag_name: '' }],
      },
    });

    await expect(runPostMergeRelease()).rejects.toThrow('Malformed release record');

    expect(mockExecRaw).not.toHaveBeenCalled();
    expect(mockExec).toHaveBeenCalledTimes(1);
  });

  it('does not emit a deployable cohort during dry-run with a cohort filter', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'dry-run') return 'true';
      if (name === 'cohort') return 'web';
      return '';
    });

    await runPostMergeRelease();

    expect(mockExec).not.toHaveBeenCalled();
    expect(mockExecRaw).not.toHaveBeenCalled();
    expect(mockCore.info).toHaveBeenCalledWith(
      'Dry-run: would skip unless the release record cohort matches `web`',
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
  });

  it('clears cohort and tags when publish-release fails', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'cohort' ? 'web' : ''));
    mockParse.mockReturnValue({
      record: {
        cohort: 'web',
        release_targets: [{ id: 'pkg-a', tag: true, tag_name: 'pkg-a@1.0.0' }],
      },
    });
    mockExec.mockImplementation(async (_cmd, args) => {
      if (args[0] === 'step' && args[1] === 'publish-release') {
        throw new Error('publish failed');
      }

      return '';
    });

    await expect(runPostMergeRelease()).rejects.toThrow('publish failed');

    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'failed');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('cohort', 'web');
  });

  it('clears cohort and tags when publish-packages fails', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'cohort') return 'web';
      if (name === 'publish-packages') return 'true';
      return '';
    });
    mockParse.mockReturnValue({
      record: {
        cohort: 'web',
        release_targets: [{ id: 'pkg-a', tag: true, tag_name: 'pkg-a@1.0.0' }],
      },
    });
    mockExec.mockImplementation(async (_cmd, args) => {
      if (args[0] === 'step' && args[1] === 'publish-packages') {
        throw new Error('registry rejected');
      }

      return '';
    });

    await expect(runPostMergeRelease()).rejects.toThrow('registry rejected');

    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'failed');
    expect(mockCore.setOutput).toHaveBeenCalledWith('release-published', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith('packages-published', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
    expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('cohort', 'web');
  });

  it.each([
    [
      'non-array release_targets',
      { cohort: 'web', release_targets: 'not-an-array' },
      'Malformed release record: `release_targets` must be an array.',
    ],
    [
      'non-object release target',
      { cohort: 'web', release_targets: ['not-an-object'] },
      'Malformed release record: each release target must be an object.',
    ],
    [
      'non-string tagged target id',
      {
        cohort: 'web',
        release_targets: [{ id: 42, tag: true, tag_name: 'pkg-a@1.0.0' }],
      },
      'Malformed release record: tagged release target `id` must be a non-empty string.',
    ],
    [
      'empty tagged target id',
      {
        cohort: 'web',
        release_targets: [{ id: '   ', tag: true, tag_name: 'pkg-a@1.0.0' }],
      },
      'Malformed release record: tagged release target `id` must be a non-empty string.',
    ],
  ])(
    'rejects malformed release_targets (%s) before preflight, tagging, or publishing',
    async (_label, record, message) => {
      mockCore.getInput.mockImplementation((name) => {
        if (name === 'cohort') return 'web';
        if (name === 'ref') return 'origin/main';
        if (name === 'publish-packages') return 'true';
        return '';
      });
      mockParse.mockReturnValue({ record });

      await expect(runPostMergeRelease()).rejects.toThrow(message);

      expect(mockExec).toHaveBeenCalledTimes(1);
      expect(mockExec).toHaveBeenCalledWith('monochange', [
        'step',
        'release-record',
        '--from',
        'origin/main',
        '--format',
        'json',
        '--progress-format',
        'json',
      ]);
      expect(mockExecRaw).not.toHaveBeenCalled();
      expect(mockCore.setOutput).toHaveBeenCalledWith('cohort', '');
      expect(mockCore.setOutput).toHaveBeenCalledWith('tags', '{}');
      expect(mockCore.setOutput).not.toHaveBeenCalledWith('tagged', 'true');
      expect(mockCore.setOutput).not.toHaveBeenCalledWith('release-published', 'true');
      expect(mockCore.setOutput).not.toHaveBeenCalledWith('packages-published', 'true');
    },
  );
});
