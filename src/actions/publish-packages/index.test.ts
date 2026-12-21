import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as core from '@actions/core';

import { runPublishPackages } from './index';

vi.mock('@actions/core');
vi.mock('../../shared/exec', () => ({ exec: vi.fn(), execRequired: vi.fn() }));
vi.mock('../../shared/json', () => ({ parseMixedOutput: vi.fn() }));
vi.mock('../../shared/monochange-cli', () => ({ resolveMonochange: vi.fn() }));

import { exec, execRequired } from '../../shared/exec';
import { parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';

const mockCore = vi.mocked(core);
const mockExec = vi.mocked(exec);
const mockExecRequired = vi.mocked(execRequired);
const mockParse = vi.mocked(parseMixedOutput);
const mockResolve = vi.mocked(resolveMonochange);

describe('runPublishPackages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCore.getInput.mockReturnValue('');
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: '1.0.0',
    });
    mockExec.mockResolvedValue({ exitCode: 0, stderr: '', stdout: '{"version":"1.0.0"}' });
    mockExecRequired.mockResolvedValue('{"published":[]}');
    mockParse.mockReturnValue({ published: [] });
  });

  it('checks the release record and runs publish-packages with default output', async () => {
    await runPublishPackages();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'release-record', '--from', 'HEAD', '--format', 'json'],
      { cwd: '.', ignoreReturnCode: true },
    );
    expect(mockExecRequired).toHaveBeenCalledWith(
      'monochange',
      [
        'step',
        'publish-packages',
        '--output',
        '.monochange/publish-result.json',
        '--format',
        'json',
      ],
      { cwd: '.' },
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'success');
    expect(mockCore.setOutput).toHaveBeenCalledWith('has-release-record', 'true');
    expect(mockCore.setOutput).toHaveBeenCalledWith(
      'output-path',
      '.monochange/publish-result.json',
    );
  });

  it('outputs null json when publish output is not JSON', async () => {
    mockParse.mockReturnValue(undefined);

    await runPublishPackages();

    expect(mockCore.setOutput).toHaveBeenCalledWith('json', 'null');
  });

  it('passes package, group, ecosystem, resume, all, stream-output, output, and format', async () => {
    mockCore.getInput.mockImplementation((name) => {
      if (name === 'resume') return 'previous.json';
      if (name === 'all') return 'true';
      if (name === 'stream-output') return 'true';
      if (name === 'output') return 'result.json';
      if (name === 'format') return 'json-min';
      if (name === 'package') return 'pkg';
      if (name === 'group') return 'grp';
      if (name === 'ecosystem') return 'cargo';
      if (name === 'working-directory') return 'packages/app';
      if (name === 'setup-monochange') return 'false';
      return '';
    });

    await runPublishPackages();

    expect(mockResolve).toHaveBeenCalledWith('false');
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'release-record', '--from', 'HEAD', '--format', 'json'],
      { cwd: 'packages/app', ignoreReturnCode: true },
    );
    expect(mockExecRequired).toHaveBeenCalledWith(
      'monochange',
      [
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
      ],
      { cwd: 'packages/app' },
    );
  });

  it('warns for a non-HEAD ref and does not forward it as --from', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'ref' ? 'origin/main' : ''));

    await runPublishPackages();

    expect(mockCore.warning).toHaveBeenCalledWith(expect.stringContaining('not applied yet'));
    expect(mockCore.warning).toHaveBeenCalledWith(expect.stringContaining('`--from`'));
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'release-record', '--from', 'origin/main', '--format', 'json'],
      { cwd: '.', ignoreReturnCode: true },
    );
    expect(mockExecRequired.mock.calls[0]?.[1]).not.toContain('--from');
  });

  it('supports dry-run without running publish-packages', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'dry-run' ? 'true' : ''));

    await runPublishPackages();

    expect(mockExecRequired).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
    expect(mockCore.setOutput).toHaveBeenCalledWith('has-release-record', 'true');
  });

  it.each([
    ['stderr', { exitCode: 1, stderr: 'No release record found at HEAD', stdout: '' }],
    ['stdout', { exitCode: 1, stderr: '', stdout: 'No release record found at HEAD' }],
  ])('skips cleanly when the release record is missing (%s)', async (_stream, result) => {
    mockExec.mockResolvedValue(result);

    await runPublishPackages();

    expect(mockExecRequired).not.toHaveBeenCalled();
    expect(mockCore.info).toHaveBeenCalledWith('No release record found at HEAD');
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('has-release-record', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('json', 'null');
    expect(mockCore.setOutput).toHaveBeenCalledWith(
      'summary',
      'No monochange release record found at HEAD.',
    );
  });

  it('fails when the release record is missing and fail-if-missing is true', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'fail-if-missing' ? 'true' : ''));
    mockExec.mockResolvedValue({ exitCode: 1, stderr: 'No release record found', stdout: '' });

    await expect(runPublishPackages()).rejects.toThrow('No release record found');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'skipped');
    expect(mockExecRequired).not.toHaveBeenCalled();
  });

  it('throws non-missing release-record failures', async () => {
    mockExec.mockResolvedValue({ exitCode: 1, stderr: 'git exploded', stdout: '' });

    await expect(runPublishPackages()).rejects.toThrow('git exploded');
  });

  it('uses the fallback message when release-record fails without output', async () => {
    mockExec.mockResolvedValue({ exitCode: 1, stderr: '', stdout: '' });

    await expect(runPublishPackages()).rejects.toThrow(
      'monochange step release-record failed for HEAD.',
    );
  });
});
