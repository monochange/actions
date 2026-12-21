import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as core from '@actions/core';

import { runPublishPackages } from './index';

vi.mock('@actions/core');
vi.mock('../../shared/exec', () => ({ exec: vi.fn(), execRequired: vi.fn() }));
vi.mock('../../shared/json', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  parseMixedOutput: vi.fn(),
}));
vi.mock('../../shared/monochange-cli', () => ({ resolveMonochange: vi.fn() }));

import { exec, execRequired } from '../../shared/exec';
import { parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';

const mockCore = vi.mocked(core);
const mockExec = vi.mocked(exec);
const mockExecRequired = vi.mocked(execRequired);
const mockParse = vi.mocked(parseMixedOutput);
const mockResolve = vi.mocked(resolveMonochange);

function diagnostic(code: string, summary: string): string {
  return JSON.stringify({ code, event: 'diagnostic', summary });
}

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
    mockParse.mockImplementation((text: string) =>
      text.includes('published') ? { published: [] } : { version: '1.0.0' },
    );
  });

  it('checks the release record and runs publish-packages with default output', async () => {
    await runPublishPackages();

    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'release-record', '--from', 'HEAD', '--format', 'json', '--progress-format', 'json'],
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
    mockParse.mockImplementation((text: string) => (text.includes('version') ? {} : undefined));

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
      ['step', 'release-record', '--from', 'HEAD', '--format', 'json', '--progress-format', 'json'],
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

  it('checks HEAD and warns when ref is not HEAD', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'ref' ? 'origin/main' : ''));

    await runPublishPackages();

    expect(mockCore.warning).toHaveBeenCalledWith(
      expect.stringContaining('Both the release-record check and publish-packages use HEAD'),
    );
    expect(mockExec).toHaveBeenCalledWith(
      'monochange',
      ['step', 'release-record', '--from', 'HEAD', '--format', 'json', '--progress-format', 'json'],
      { cwd: '.', ignoreReturnCode: true },
    );
    expect(mockExecRequired.mock.calls[0]?.[1]).not.toContain('--from');
    expect(mockExecRequired.mock.calls[0]?.[1]).not.toContain('origin/main');
  });

  it('supports dry-run without running publish-packages', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'dry-run' ? 'true' : ''));

    await runPublishPackages();

    expect(mockExecRequired).not.toHaveBeenCalled();
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'dry-run');
    expect(mockCore.setOutput).toHaveBeenCalledWith('has-release-record', 'true');
  });

  it('skips cleanly when the CLI reports a structured missing-record diagnostic', async () => {
    mockExec.mockResolvedValue({
      exitCode: 1,
      stderr: [
        'Loaded workspace configuration',
        '{"event":"phase_started"}',
        '[]',
        JSON.stringify({ event: 'diagnostic', summary: 1 }),
        diagnostic(
          'release.record_failed',
          'no monochange release record found in first-parent ancestry from `HEAD`',
        ),
      ].join('\n'),
      stdout: '',
    });

    await runPublishPackages();

    expect(mockExecRequired).not.toHaveBeenCalled();
    expect(mockCore.info).toHaveBeenCalledWith(
      'no monochange release record found in first-parent ancestry from `HEAD`',
    );
    expect(mockCore.setOutput).toHaveBeenCalledWith('result', 'skipped');
    expect(mockCore.setOutput).toHaveBeenCalledWith('has-release-record', 'false');
    expect(mockCore.setOutput).toHaveBeenCalledWith('json', 'null');
    expect(mockCore.setOutput).toHaveBeenCalledWith(
      'summary',
      'No monochange release record found at HEAD.',
    );
  });

  it('fails when the record command succeeds without a parsed record', async () => {
    mockExec.mockResolvedValue({ exitCode: 0, stderr: '{not json', stdout: 'null' });
    mockParse.mockReturnValue(undefined);

    await expect(runPublishPackages()).rejects.toThrow(
      'monochange step release-record returned no release record for HEAD.',
    );
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'skipped');
    expect(mockExecRequired).not.toHaveBeenCalled();
  });

  it('fails when release.record_failed reports a malformed record instead of a missing one', async () => {
    mockExec.mockResolvedValue({
      exitCode: 1,
      stderr: diagnostic(
        'release.record_failed',
        'release record schema version 99 is unsupported',
      ),
      stdout: '',
    });

    await expect(runPublishPackages()).rejects.toThrow(
      'release record schema version 99 is unsupported',
    );
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'skipped');
    expect(mockExecRequired).not.toHaveBeenCalled();
  });

  it('fails when the release record is missing and fail-if-missing is true', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'fail-if-missing' ? 'true' : ''));
    mockExec.mockResolvedValue({
      exitCode: 1,
      stderr: diagnostic(
        'release.record_failed',
        'no monochange release record found in first-parent ancestry from `HEAD`',
      ),
      stdout: '',
    });

    await expect(runPublishPackages()).rejects.toThrow(
      'no monochange release record found in first-parent ancestry from `HEAD`',
    );
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'skipped');
    expect(mockExecRequired).not.toHaveBeenCalled();
  });

  it('does not treat a successful null record as missing even with fail-if-missing true', async () => {
    mockCore.getInput.mockImplementation((name) => (name === 'fail-if-missing' ? 'true' : ''));
    mockExec.mockResolvedValue({ exitCode: 0, stderr: '', stdout: 'null' });
    mockParse.mockReturnValue(undefined);

    await expect(runPublishPackages()).rejects.toThrow(
      'monochange step release-record returned no release record for HEAD.',
    );
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'skipped');
  });

  it('fails when release.record_failed lacks a string summary', async () => {
    mockExec.mockResolvedValue({
      exitCode: 1,
      stderr: JSON.stringify({ code: 'release.record_failed', event: 'diagnostic', summary: 42 }),
      stdout: '',
    });

    await expect(runPublishPackages()).rejects.toThrow('release.record_failed');
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'skipped');
    expect(mockExecRequired).not.toHaveBeenCalled();
  });

  it('fails on real CLI failures and never treats them as missing', async () => {
    mockExec.mockResolvedValue({
      exitCode: 1,
      stderr: diagnostic('git.failed', 'could not resolve ref `does-not-exist` to a commit'),
      stdout: '',
    });

    await expect(runPublishPackages()).rejects.toThrow(
      'could not resolve ref `does-not-exist` to a commit',
    );
    expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'skipped');
    expect(mockExecRequired).not.toHaveBeenCalled();
  });

  it.each([
    ['stderr', { exitCode: 1, stderr: 'git exploded', stdout: '' }, 'git exploded'],
    ['stdout', { exitCode: 1, stderr: '', stdout: 'git exploded' }, 'git exploded'],
    [
      'empty output',
      { exitCode: 1, stderr: '', stdout: '' },
      'monochange step release-record failed for HEAD.',
    ],
  ])(
    'fails with the command output when release-record fails (%s)',
    async (_label, result, message) => {
      mockExec.mockResolvedValue(result);

      await expect(runPublishPackages()).rejects.toThrow(message);
      expect(mockCore.setOutput).not.toHaveBeenCalledWith('result', 'skipped');
    },
  );
});
