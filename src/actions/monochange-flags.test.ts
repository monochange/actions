import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
  tool?: { name?: string; version?: string };
}

interface CliPackage {
  bin?: { monochange?: string };
  name?: string;
  version?: string;
}

interface RootPackage {
  devDependencies?: Record<string, string>;
}

const PLATFORM_PACKAGES: Record<string, Record<string, readonly string[]>> = {
  darwin: {
    arm64: ['@monochange/cli-darwin-arm64'],
    x64: ['@monochange/cli-darwin-x64'],
  },
  linux: {
    arm64: ['@monochange/cli-linux-arm64-gnu', '@monochange/cli-linux-arm64-musl'],
    x64: ['@monochange/cli-linux-x64-gnu', '@monochange/cli-linux-x64-musl'],
  },
  win32: {
    arm64: ['@monochange/cli-win32-arm64-msvc'],
    x64: ['@monochange/cli-win32-x64-msvc'],
  },
};

function optionNames(option: CliOption): string[] {
  return [...(option.names ?? []), ...(option.canonical_name ? [option.canonical_name] : [])];
}

/** Resolve the native binary owned by the pinned @monochange/cli package. */
function resolveNativeCliBinary(cliPackageDir: string): string {
  const candidates = PLATFORM_PACKAGES[process.platform]?.[process.arch] ?? [];
  const binaryName = process.platform === 'win32' ? 'monochange.exe' : 'monochange';
  const cliRequire = createRequire(join(cliPackageDir, 'package.json'));

  for (const candidate of candidates) {
    try {
      const candidatePackageJson = cliRequire.resolve(`${candidate}/package.json`);
      const binary = join(dirname(candidatePackageJson), 'bin', binaryName);

      if (existsSync(binary)) {
        return binary;
      }
    } catch {
      // Try the next platform package candidate.
    }
  }

  throw new Error(
    `Could not resolve the pinned monochange native binary for ${process.platform}/${process.arch} from ${cliPackageDir}.`,
  );
}

function commandFailure(detail: string, binary: string): Error {
  return new Error(`Pinned monochange snapshot failed (${binary}): ${detail}`);
}

/** Load the machine-readable command and flag surface from the pinned CLI binary. */
function readCliSurface(): Map<string, Set<string>> {
  const require = createRequire(import.meta.url);
  const packageJsonPath = require.resolve('@monochange/cli/package.json');
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as CliPackage;
  const rootPackage = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  ) as RootPackage;
  const pinnedVersion = rootPackage.devDependencies?.['@monochange/cli'];

  if (!pinnedVersion || !packageJson.version || packageJson.version !== pinnedVersion) {
    throw new Error(
      `Guard resolved @monochange/cli ${packageJson.version ?? 'unknown'} from ${packageJsonPath}, expected pinned devDependency ${pinnedVersion ?? 'unknown'}.`,
    );
  }

  const binary = resolveNativeCliBinary(dirname(packageJsonPath));
  const result = spawnSync(binary, ['snapshot', '--view', 'full'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });

  if (result.error) {
    throw commandFailure(result.error.message, binary);
  }

  if (result.signal) {
    throw commandFailure(`terminated by signal ${result.signal}`, binary);
  }

  if (result.status !== 0) {
    throw commandFailure(
      `exited with status ${String(result.status)}: ${result.stderr.trim().slice(-2000)}`,
      binary,
    );
  }

  const raw = result.stdout;

  if (raw.trim() === '') {
    throw commandFailure('produced empty stdout', binary);
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw commandFailure(
      `output was incomplete or invalid JSON (${raw.length} bytes): ${error instanceof Error ? error.message : String(error)}`,
      binary,
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw commandFailure('output was not a JSON object', binary);
  }

  const snapshot = parsed as CliSnapshot;

  if (snapshot.tool?.version !== packageJson.version) {
    throw commandFailure(
      `reported version ${snapshot.tool?.version ?? 'unknown'}, expected ${packageJson.version}`,
      binary,
    );
  }

  if (!Array.isArray(snapshot.commands)) {
    throw commandFailure('snapshot is missing commands', binary);
  }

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

/**
 * Read the safe `--help` flag surface from an optional real monochange binary.
 * Set MONOCHANGE_REAL_CLI=/path/to/monochange to run the non-HEAD ref matrix.
 */
function readOptionalRealCliHelpSurface(): Map<string, Set<string>> | undefined {
  const binary = process.env.MONOCHANGE_REAL_CLI?.trim();

  if (!binary) {
    return undefined;
  }

  const helpSurface = new Map<string, Set<string>>();

  for (const step of ['publish-packages', 'publish-release', 'release-record', 'tag-release']) {
    const result = spawnSync(binary, ['step', step, '--help'], {
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    });

    if (result.error) {
      throw new Error(`Real monochange help failed (${binary}): ${result.error.message}`);
    }

    if (result.signal) {
      throw new Error(`Real monochange help terminated by signal ${result.signal} (${binary})`);
    }

    if (result.status !== 0) {
      throw new Error(
        `Real monochange help failed (${binary}): exited with status ${String(result.status)}: ${result.stderr.trim().slice(-2000)}`,
      );
    }

    const output = `${result.stdout}\n${result.stderr}`;

    if (output.trim() === '') {
      throw new Error(`Real monochange help produced empty output (${binary}) for ${step}`);
    }

    const flags = new Set<string>();

    for (const match of output.matchAll(/--[a-z0-9][a-z0-9-]*/g)) {
      const flag = match[0];

      if (flag) {
        flags.add(flag);
      }
    }

    helpSurface.set(`step ${step}`, flags);
  }

  return helpSurface;
}

const realCliSurface = readOptionalRealCliHelpSurface();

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

function invalidFlags(argv: string[], targetSurface: Map<string, Set<string>>): string[] {
  const { path, firstFlagIndex } = commandPath(argv);
  const allowed = targetSurface.get(path);

  if (!allowed) {
    return [`<unknown command ${path}>`];
  }

  return flagsIn(argv, firstFlagIndex).filter((flag) => !allowed.has(flag));
}

function expectCapturedCommandsToMatchCli(targetSurface = surface): void {
  expect(commands.length, 'action invoked monochange at least once').toBeGreaterThan(0);

  const violations: string[] = [];

  for (const argv of commands) {
    const invalid = invalidFlags(argv, targetSurface);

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
        if (args.includes('--help')) {
          return {
            exitCode: 0,
            stderr: '',
            stdout:
              args[1] === 'publish-release'
                ? '      --from-ref <FROM-REF>\n'
                : '      --from <FROM>\n',
          };
        }

        commands.push([...args]);

        return { exitCode: 0, stderr: '', stdout: '{}' };
      }

      if (command === 'git' && args[0] === 'rev-parse') {
        return { exitCode: 0, stderr: '', stdout: 'abc1234\n' };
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

  it('covers post-merge-release with a non-HEAD ref when package publishing is disabled', async () => {
    inputs = {
      ref: 'origin/main',
      'publish-packages': 'false',
    };

    await runPostMergeRelease();

    expect(commands).toContainEqual([
      'step',
      'release-record',
      '--from',
      'origin/main',
      '--format',
      'json',
    ]);
    expect(commands).toContainEqual(['step', 'tag-release', '--from', 'origin/main']);
    expect(commands).toContainEqual(['step', 'publish-release', '--from-ref', 'origin/main']);
    expectCapturedCommandsToMatchCli();
  });

  it('covers publish-packages', async () => {
    inputs = {
      ecosystem: 'cargo',
      format: 'json',
      group: 'grp',
      output: 'result.json',
      package: 'pkg',
      ref: 'HEAD',
      resume: 'previous.json',
      all: 'true',
      'stream-output': 'true',
    };

    await runPublishPackages();

    const publishCommand = commands.find((argv) => argv.includes('publish-packages'));
    expect(publishCommand).toBeDefined();
    expect(publishCommand).not.toContain('--from');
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
      'skip-labels': 'skip',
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

const describeRealCli = realCliSurface ? describe : describe.skip;

describeRealCli('monochange action flags match the optional real CLI', () => {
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
      version: 'monochange 0.27.0',
    });
    mockExec.mockImplementation(async (command, args) => {
      if (command === 'monochange') {
        if (args.includes('--help')) {
          return {
            exitCode: 0,
            stderr: '',
            stdout:
              args[1] === 'publish-release'
                ? '      --from-ref <FROM-REF>\n'
                : '      --from <FROM>\n',
          };
        }

        commands.push([...args]);

        return { exitCode: 0, stderr: '', stdout: '{}' };
      }

      if (command === 'git' && args[0] === 'rev-parse') {
        return { exitCode: 0, stderr: '', stdout: 'abc1234\n' };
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

      return '{}';
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('finds the new ref-forwarding flags in the real CLI help surface', () => {
    const cliSurface = realCliSurface;

    if (!cliSurface) {
      throw new Error('MONOCHANGE_REAL_CLI is required for the real CLI matrix');
    }

    expect(cliSurface.get('step publish-packages')?.has('--from')).toBe(true);
    expect(cliSurface.get('step publish-release')?.has('--from-ref')).toBe(true);
  });

  it('validates non-HEAD publish-packages generated arguments against the real CLI', async () => {
    const cliSurface = realCliSurface;

    if (!cliSurface) {
      throw new Error('MONOCHANGE_REAL_CLI is required for the real CLI matrix');
    }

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

    expect(commands).toContainEqual([
      'step',
      'publish-packages',
      '--output',
      'result.json',
      '--format',
      'json',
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
    expectCapturedCommandsToMatchCli(cliSurface);
  });

  it('validates non-HEAD post-merge-release generated arguments against the real CLI', async () => {
    const cliSurface = realCliSurface;

    if (!cliSurface) {
      throw new Error('MONOCHANGE_REAL_CLI is required for the real CLI matrix');
    }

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
      'publish-packages': 'true',
    };

    await runPostMergeRelease();

    expect(commands).toContainEqual(['step', 'publish-release', '--from-ref', 'origin/main']);
    expect(commands).toContainEqual([
      'step',
      'publish-packages',
      '--output',
      'result.json',
      '--format',
      'json',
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
    expectCapturedCommandsToMatchCli(cliSurface);
  });
});
