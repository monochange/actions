import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cliEnvironment, defaultGitIdentity } from './cli-environment';
import { exec } from './exec';

vi.mock('./exec', () => ({ exec: vi.fn() }));

const NAME = 'github-actions[bot]';
const EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';

function configure(stdout: string): void {
  vi.mocked(exec).mockResolvedValue({ exitCode: stdout ? 0 : 1, stderr: '', stdout });
}

beforeEach(() => {
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, undefined);
    vi.stubEnv(`GIT_${role}_EMAIL`, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('defaultGitIdentity', () => {
  it('fills in the identity of a fresh runner', async () => {
    configure('');

    expect(await defaultGitIdentity('.')).toEqual({
      GIT_AUTHOR_EMAIL: EMAIL,
      GIT_AUTHOR_NAME: NAME,
      GIT_COMMITTER_EMAIL: EMAIL,
      GIT_COMMITTER_NAME: NAME,
    });
  });

  it('keeps a configured identity', async () => {
    configure('user.name Release Manager\nuser.email release@example.invalid\n');

    expect(await defaultGitIdentity('.')).toEqual({});
  });

  it('only fills in what neither the configuration nor the environment sets', async () => {
    configure('user.name \nauthor.name Author\ncommitter.email committer@example.invalid\n');
    vi.stubEnv('GIT_AUTHOR_EMAIL', 'author@example.invalid');

    expect(await defaultGitIdentity('.')).toEqual({ GIT_COMMITTER_NAME: NAME });
  });
});

describe('cliEnvironment', () => {
  it('inherits the environment without overrides', () => {
    expect(cliEnvironment('')).toBeUndefined();
  });

  it('adds the token and the identity to the environment', () => {
    vi.stubEnv('INHERITED', 'value');

    expect(cliEnvironment('token', { GIT_AUTHOR_NAME: NAME })).toMatchObject({
      GITHUB_TOKEN: 'token',
      GIT_AUTHOR_NAME: NAME,
      INHERITED: 'value',
    });
  });
});
