import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as core from '@actions/core';

vi.mock('@actions/core', () => ({
  addPath: vi.fn(),
  error: vi.fn(),
  getInput: vi.fn(),
  info: vi.fn(),
  setFailed: vi.fn(),
  setOutput: vi.fn(),
  setSecret: vi.fn(),
  summary: { addRaw: vi.fn().mockReturnThis(), write: vi.fn().mockResolvedValue(undefined) },
  warning: vi.fn(),
}));

vi.mock('../shared/exec', () => ({
  exec: vi.fn(),
  execRequired: vi.fn(),
}));

vi.mock('../shared/monochange-cli', () => ({
  resolveMonochange: vi.fn(),
}));

vi.mock('../shared/github', () => ({
  context: {
    actor: 'tester',
    eventName: 'push',
    payload: {},
    ref: 'refs/heads/main',
    repo: { owner: 'monochange', repo: 'actions' },
    runId: 1,
    sha: 'sha',
  },
  getOctokit: vi.fn(),
}));

import * as github from '../shared/github';
import { exec, execRequired } from '../shared/exec';
import { resolveMonochange } from '../shared/monochange-cli';

import { runChangeClassification } from './change-classification';
import { runChangesetPolicy } from './changeset-policy';
import { runCheck } from './check';
import { buildDecideArgs, buildVerifyArgs, type CiGitHubContext, type CiInputs } from './ci';
import { runCheck as runCiCheck } from './ci/check';
import { runHostedRelease } from './hosted-release';
import { runOpenReleaseRequest } from './open-release-request';
import { runPostMergeRelease } from './post-merge-release';
import { runPublishPackages } from './publish-packages';
import { runPublishPlan } from './publish-plan';
import { runPublishReadiness } from './publish-readiness';
import { runReleasePreview } from './release-preview';
import { runReleasePr } from './release-pr';
import { runReleaseRecord } from './release-record';
import { runSyncRelease } from './sync-release';
import { runTagRelease } from './tag-release';

interface CliOption {
  canonical_name?: string;
  names?: string[];
}

interface CliCommand {
  commands?: CliCommand[];
  options?: CliOption[];
  path: string[];
}

interface CliSnapshot {
  commands?: CliCommand[];
  global_options?: CliOption[];
}

interface CliPackage {
  bin?: { monochange?: string };
}

function optionNames(option: CliOption): string[] {
  return [...(option.names ?? []), ...(option.canonical_name ? [option.canonical_name] : [])];
}

/** Load the machine-readable command and flag surface from the pinned CLI binary. */
function readCliSurface(): Map<string, Set<string>> {
  const require = createRequire(import.meta.url);
  const packageJsonPath = require.resolve('@monochange/cli/package.json');
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as CliPackage;
  const binary = join(dirname(packageJsonPath), packageJson.bin?.monochange ?? 'bin/monochange.js');
  const raw = execFileSync(process.execPath, [binary, 'snapshot', '--view', 'full'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const snapshot = JSON.parse(raw) as CliSnapshot;
  const surface = new Map<string, Set<string>>();
  const globalFlags = new Set<string>();

  for (const option of snapshot.global_options ?? []) {
    for (const name of optionNames(option)) {
      globalFlags.add(name);
    }
  }

  const addCommands = (commands: CliCommand[] | undefined): void => {
    for (const command of commands ?? []) {
      const flags = new Set(globalFlags);

      for (const option of command.options ?? []) {
        for (const name of optionNames(option)) {
          flags.add(name);
        }
      }

      surface.set(command.path.join(' '), flags);
      addCommands(command.commands);
    }
  };

  addCommands(snapshot.commands);

  return surface;
}

const surface = readCliSurface();

const mockCore = vi.mocked(core);
const mockExec = vi.mocked(exec);
const mockExecRequired = vi.mocked(execRequired);
const mockGitHub = vi.mocked(github);
const mockResolve = vi.mocked(resolveMonochange);

let inputs: Record<string, string> = {};
let commands: string[][] = [];

const releaseRequestJson = JSON.stringify({
  release_request: {
    base_branch: 'main',
    head_branch: 'monochange/release/test',
    owner: 'monochange',
    repo: 'actions',
  },
});

function commandPath(argv: string[]): { path: string; firstFlagIndex: number } {
  const first = argv[0];

  if (!first) {
    throw new Error('monochange argv must not be empty');
  }

  const nested = ['step', 'change', 'ci', 'run'];
  const second = argv[1];

  if (nested.includes(first) && second && !second.startsWith('-')) {
    return { path: `${first} ${second}`, firstFlagIndex: 2 };
  }

  return { path: first, firstFlagIndex: 1 };
}

function flagsIn(argv: string[], firstFlagIndex: number): string[] {
  const flags: string[] = [];

  for (const token of argv.slice(firstFlagIndex)) {
    if (token.startsWith('-') && token.length > 1) {
      flags.push(token.split('=')[0] ?? token);
    }
  }

  return flags;
}

function invalidFlags(argv: string[]): string[] {
  const { path, firstFlagIndex } = commandPath(argv);

  if (path === 'run' || path.startsWith('run ')) {
    // `monochange run <name>` flags are declared by the consumer repository's
    // monochange.toml command, so they are not part of the CLI binary surface.
    if (!surface.has('run')) {
      return ['<run command>'];
    }

    return [];
  }

  const allowed = surface.get(path);

  if (!allowed) {
    return [`<unknown command ${path}>`];
  }

  return flagsIn(argv, firstFlagIndex).filter((flag) => !allowed.has(flag));
}

function expectCapturedCommandsToMatchCli(): void {
  expect(commands.length, 'action invoked monochange at least once').toBeGreaterThan(0);

  const violations: string[] = [];

  for (const argv of commands) {
    const invalid = invalidFlags(argv);

    if (invalid.length > 0) {
      const { path } = commandPath(argv);
      violations.push(
        `\`monochange ${argv.join(' ')}\` (${path}) uses unsupported flag(s): ${invalid.join(', ')}`,
      );
    }
  }

  expect(violations).toEqual([]);
}

const ciContext: CiGitHubContext = {
  before: 'before-sha',
  branch: 'feature',
  commit: 'sha',
  commitMessage: 'feat: change',
  defaultBranch: 'main',
  eventName: 'push',
  labels: ['bug'],
  ref: 'refs/heads/feature',
};

const ciInputs: CiInputs = {
  apiKey: 'api-key',
  apiUrl: 'https://api.example',
  authToken: 'auth-token',
  base: 'origin/main',
  cloudflareAccountId: 'account',
  decisions: '{}',
  head: 'HEAD',
  mode: 'decide',
  model: 'model',
  needs: '{}',
  onError: 'run-all',
  provider: 'openai-compatible',
  repoId: 'repo',
  requireAuth: true,
  setupMonochange: 'true',
  workflow: 'ci.yml,other.yml',
  workingDirectory: '.',
};

describe('monochange action flags match the pinned CLI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inputs = {};
    commands = [];
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', 'https://token.actions.example/request');
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'request-token');
    vi.stubEnv('GITHUB_HEAD_REF', '');
    mockCore.getInput.mockImplementation((name) => inputs[name] ?? '');
    mockResolve.mockResolvedValue({
      command: 'monochange',
      source: 'existing-monochange',
      version: 'monochange 0.26.0',
    });
    mockExec.mockImplementation(async (command, args) => {
      if (command === 'monochange') {
        commands.push([...args]);

        return { exitCode: 0, stderr: '', stdout: '{}' };
      }

      return { exitCode: 0, stderr: '', stdout: '' };
    });
    mockExecRequired.mockImplementation(async (command, args) => {
      if (command === 'monochange') {
        commands.push([...args]);
      }

      if (args.includes('release-record')) {
        return JSON.stringify({ version: '1.0.0' });
      }

      if (args.includes('open-release-request')) {
        return releaseRequestJson;
      }

      return '{}';
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('covers post-merge-release', async () => {
    inputs = {
      'base-branch': 'trunk',
      'publish-packages': 'true',
      package: 'pkg',
      group: 'grp',
      ecosystem: 'cargo',
      resume: 'previous.json',
      all: 'true',
      'stream-output': 'true',
      output: 'result.json',
      ref: 'HEAD',
      'sync-release': 'true',
      'open-next-cut': 'true',
      'target-branch': 'main',
    };

    await runPostMergeRelease();

    expectCapturedCommandsToMatchCli();
  });

  it('covers publish-packages', async () => {
    inputs = {
      ecosystem: 'cargo',
      format: 'json',
      group: 'grp',
      output: 'result.json',
      package: 'pkg',
      ref: 'origin/main',
      resume: 'previous.json',
      all: 'true',
      'stream-output': 'true',
    };

    await runPublishPackages();

    expect(commands.some((argv) => argv.includes('publish-packages'))).toBe(true);
    expectCapturedCommandsToMatchCli();
  });

  it('covers change-classification', async () => {
    inputs = {
      base: 'origin/main',
      'dependency-propagation': 'public',
      'detection-level': 'semantic',
      head: 'HEAD',
      'include-unchanged': 'true',
      labels: 'bug,feature',
      packages: 'pkg-a,pkg-b',
      'post-comment': 'false',
      release: 'v1.0.0',
    };

    await runChangeClassification().catch(() => undefined);

    expectCapturedCommandsToMatchCli();
  });

  it('covers changeset-policy', async () => {
    inputs = {
      'changed-paths': 'src/a.ts,src/b.ts',
      'comment-on-failure': 'false',
      from: 'origin/main',
      labels: 'bug,feature',
    };

    await runChangesetPolicy();

    expectCapturedCommandsToMatchCli();
  });

  it('covers check', async () => {
    inputs = { format: 'json' };

    await runCheck();

    expectCapturedCommandsToMatchCli();
  });

  it('covers ci', async () => {
    commands.push(buildDecideArgs(ciInputs, ciContext));
    commands.push(
      buildVerifyArgs({
        conclusion: 'success',
        context: ciContext,
        inputs: ciInputs,
        jobId: 'test',
        priorDecision: true,
      }),
    );

    await runCiCheck('monochange', ciInputs);

    expectCapturedCommandsToMatchCli();
  });

  it('covers hosted-release', async () => {
    inputs = {
      from: 'origin/main',
      'github-token': 'gh-token',
      refresh: 'true',
    };
    mockGitHub.getOctokit.mockReturnValue({
      rest: {
        git: {
          getCommit: vi.fn().mockResolvedValue({
            data: { verification: { reason: 'valid', verified: true } },
          }),
          getRef: vi.fn().mockResolvedValue({ data: { object: { sha: 'release-sha' } } }),
        },
        pulls: {
          list: vi.fn().mockResolvedValue({
            data: [{ html_url: 'https://github.com/monochange/actions/pull/42', number: 42 }],
          }),
        },
      },
    } as unknown as ReturnType<typeof github.getOctokit>);

    await runHostedRelease();

    expectCapturedCommandsToMatchCli();
  });

  it('covers open-release-request', async () => {
    inputs = { format: 'json' };

    await runOpenReleaseRequest();

    expectCapturedCommandsToMatchCli();
  });

  it('covers publish-plan', async () => {
    inputs = { format: 'json', readiness: 'readiness.json' };

    await runPublishPlan();

    expectCapturedCommandsToMatchCli();
  });

  it('covers publish-readiness', async () => {
    inputs = { output: 'readiness.json', ref: 'HEAD' };

    await runPublishReadiness();

    expectCapturedCommandsToMatchCli();
  });

  it('covers release-preview', async () => {
    inputs = { diff: 'true', format: 'json' };

    await runReleasePreview();

    expectCapturedCommandsToMatchCli();
  });

  it('covers release-pr', async () => {
    inputs = {
      'banner-only': 'true',
      format: 'json',
      from: 'origin/main',
      refresh: 'true',
    };

    await runReleasePr();

    expectCapturedCommandsToMatchCli();
  });

  it('covers release-record', async () => {
    inputs = { ref: 'HEAD' };

    await runReleaseRecord();

    expectCapturedCommandsToMatchCli();
  });

  it('covers both sync-release modes', async () => {
    inputs = {
      backend: 'hosted',
      format: 'json',
      from: 'HEAD',
      mode: 'semantic_pr',
      'open-request': 'true',
    };

    await runSyncRelease();

    commands = [];
    inputs = {
      backend: 'hosted',
      format: 'json',
      from: 'HEAD',
      mode: 'none',
      'open-request': 'false',
    };

    await runSyncRelease();

    expectCapturedCommandsToMatchCli();
  });

  it('covers tag-release', async () => {
    inputs = { ref: 'HEAD' };

    await runTagRelease();

    expectCapturedCommandsToMatchCli();
  });
});
