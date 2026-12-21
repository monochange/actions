import { beforeEach, describe, expect, it, vi } from 'vitest';

import { exec } from './exec';
import { buildPublishReleaseArgs, isNonHeadRef, preflightPublishPackagesRef } from './publish-ref';

vi.mock('./exec', () => ({
  exec: vi.fn(),
}));

const mockExec = vi.mocked(exec);

function result(stdout = '', stderr = '', exitCode = 0) {
  return { exitCode, stderr, stdout };
}

const baseOptions = {
  command: 'monochange',
  cwd: '.',
  ref: 'origin/main',
  version: 'monochange 0.27.0',
};

describe('publish ref helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('only treats non-HEAD refs as explicit refs', () => {
    expect(isNonHeadRef('HEAD')).toBe(false);
    expect(isNonHeadRef('origin/main')).toBe(true);
  });

  it('builds publish-release args with --from-ref only for non-HEAD refs', () => {
    expect(buildPublishReleaseArgs('HEAD')).toEqual(['step', 'publish-release']);
    expect(buildPublishReleaseArgs('origin/main')).toEqual([
      'step',
      'publish-release',
      '--from-ref',
      'origin/main',
    ]);
  });

  it('does nothing for HEAD without running preflight commands', async () => {
    await preflightPublishPackagesRef({ ...baseOptions, ref: 'HEAD' });

    expect(mockExec).not.toHaveBeenCalled();
  });

  it('passes when the CLI supports both flags and checkout HEAD matches the ref', async () => {
    mockExec.mockImplementation(async (command, args) => {
      if (command === 'monochange' && args.includes('--help')) {
        return args[1] === 'publish-packages'
          ? result('      --from <FROM>  Git ref\n')
          : result('      --from-ref <FROM-REF>  Git ref\n');
      }

      return result('abc1234def5678\n');
    });

    await preflightPublishPackagesRef({ ...baseOptions, includePublishRelease: true });

    expect(mockExec).toHaveBeenCalledWith('monochange', ['step', 'publish-packages', '--help'], {
      cwd: '.',
      ignoreReturnCode: true,
    });
    expect(mockExec).toHaveBeenCalledWith('monochange', ['step', 'publish-release', '--help'], {
      cwd: '.',
      ignoreReturnCode: true,
    });
    expect(mockExec).toHaveBeenCalledWith(
      'git',
      ['rev-parse', '--verify', 'origin/main^{commit}'],
      {
        cwd: '.',
        ignoreReturnCode: true,
      },
    );
    expect(mockExec).toHaveBeenCalledWith('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
      cwd: '.',
      ignoreReturnCode: true,
    });
  });

  it('accepts flag support reported on stderr', async () => {
    mockExec.mockImplementation(async (command) => {
      if (command === 'monochange') {
        return result('', '--from <FROM>');
      }

      return result('abc1234\n');
    });

    await preflightPublishPackagesRef(baseOptions);
  });

  it('rejects a CLI whose publish-packages help does not list --from', async () => {
    mockExec.mockResolvedValueOnce(result('      --from-ref <FROM-REF>  Not package from\n'));

    let message = '';

    try {
      await preflightPublishPackagesRef(baseOptions);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('does not support `step publish-packages --from <ref>`');
    expect(message).toContain(
      'Upgrade monochange to a release that supports `publish-packages --from`',
    );
    expect(message).toContain('check out `origin/main` and run with ref: HEAD');
    expect(mockExec).toHaveBeenCalledTimes(1);
  });

  it('rejects a CLI whose help command fails even if the output mentions the flag', async () => {
    mockExec.mockResolvedValueOnce(result('--from <FROM>', 'broken help', 1));

    await expect(preflightPublishPackagesRef(baseOptions)).rejects.toThrow(
      'does not support `step publish-packages --from <ref>`',
    );
  });

  it('rejects a CLI without publish-release --from-ref support before git checks', async () => {
    mockExec
      .mockResolvedValueOnce(result('--from <FROM>'))
      .mockResolvedValueOnce(result('--from-other <OTHER>'));

    await expect(
      preflightPublishPackagesRef({ ...baseOptions, includePublishRelease: true }),
    ).rejects.toThrow('does not support `step publish-release --from-ref <ref>`');
    expect(mockExec).toHaveBeenCalledTimes(2);
  });

  it('fails closed when the selected ref cannot be resolved to a commit', async () => {
    mockExec
      .mockResolvedValueOnce(result('--from <FROM>'))
      .mockResolvedValueOnce(result('', 'fatal: Needed a single revision', 128));

    await expect(preflightPublishPackagesRef(baseOptions)).rejects.toThrow(
      'Could not resolve ref `origin/main` to a commit before publishing',
    );
    expect(mockExec).toHaveBeenCalledTimes(2);
  });

  it('fails closed when git reports an empty commit for a ref', async () => {
    mockExec.mockResolvedValueOnce(result('--from <FROM>')).mockResolvedValueOnce(result('   \n'));

    await expect(preflightPublishPackagesRef(baseOptions)).rejects.toThrow(
      'Could not resolve ref `origin/main` to a commit before publishing',
    );
  });

  it('rejects a requested ref that does not match the checked-out HEAD', async () => {
    mockExec.mockImplementation(async (command, args) => {
      if (command === 'monochange') {
        return result('--from <FROM>');
      }

      return result(args[2] === 'HEAD^{commit}' ? 'bbbbbbb2222222\n' : 'aaaaaaa1111111\n');
    });

    await expect(preflightPublishPackagesRef(baseOptions)).rejects.toThrow(
      'ref `origin/main` resolves to commit aaaaaaa but the current checkout HEAD is bbbbbbb',
    );
    await expect(preflightPublishPackagesRef(baseOptions)).rejects.toThrow(
      'Check out `origin/main` first',
    );
  });
});
