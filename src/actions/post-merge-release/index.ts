import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as core from '@actions/core';

import { exec, execRequired } from '../../shared/exec';
import * as github from '../../shared/github';
import { isRecord, parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';
import { buildPublishPackagesArgs, readPublishPackagesInputs } from '../../shared/publish-packages';
import {
  buildPublishReleaseArgs,
  isNonHeadRef,
  preflightPublishPackagesRef,
} from '../../shared/publish-ref';

export interface PostMergeReleaseInputs {
  setupMonochange: string;
  ref: string;
  targetBranch: string;
  baseBranch: string;
  githubToken: string;
  syncRelease: boolean;
  openNextCut: boolean;
  publishPackages: boolean;
  dryRun: boolean;
  debug: boolean;
}

function readInputs(): PostMergeReleaseInputs {
  return {
    baseBranch: core.getInput('base-branch').trim(),
    debug: getBoolean('debug'),
    dryRun: getBoolean('dry-run'),
    githubToken: core.getInput('github-token').trim(),
    openNextCut: getBoolean('open-next-cut'),
    publishPackages: getBoolean('publish-packages'),
    ref: core.getInput('ref').trim() || 'HEAD',
    setupMonochange: core.getInput('setup-monochange').trim() || 'true',
    syncRelease: getBoolean('sync-release'),
    targetBranch: core.getInput('target-branch').trim(),
  };
}

function getBoolean(name: string): boolean {
  const value = core.getInput(name).trim().toLowerCase();

  return ['true', '1', 'yes', 'on'].includes(value);
}

function hasSyncedFromCommit(record: unknown): boolean {
  if (!isRecord(record)) {
    return false;
  }

  if (typeof record.synced_from_commit === 'string' && record.synced_from_commit.length > 0) {
    return true;
  }

  if (
    isRecord(record.record) &&
    typeof record.record.synced_from_commit === 'string' &&
    record.record.synced_from_commit.length > 0
  ) {
    return true;
  }

  return false;
}

function buildCliEnv(githubToken: string): Record<string, string> | undefined {
  if (!githubToken) {
    return undefined;
  }

  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    GITHUB_TOKEN: githubToken,
  };
}

function getRepositoryDefaultBranch(): string {
  const context = (github as { context?: typeof github.context }).context;
  const repository: unknown = context?.payload.repository;

  if (
    isRecord(repository) &&
    typeof repository.default_branch === 'string' &&
    repository.default_branch.trim() !== ''
  ) {
    return repository.default_branch.trim();
  }

  return '';
}

async function resolveDefaultBranch(configuredBaseBranch: string): Promise<string> {
  // Root action.yml defaults `base-branch` to `main` for the `merge` variant.
  // Respect an explicit non-default value; otherwise prefer GitHub event
  // metadata or `origin/HEAD` so non-`main` repositories resolve accurately.
  if (configuredBaseBranch && configuredBaseBranch !== 'main') {
    return configuredBaseBranch;
  }

  const repositoryDefault = getRepositoryDefaultBranch();

  if (repositoryDefault) {
    return repositoryDefault;
  }

  const originHead = await exec(
    'git',
    ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
    { ignoreReturnCode: true },
  );

  if (originHead.exitCode === 0) {
    const ref = originHead.stdout.trim();
    const prefix = 'origin/';

    if (ref.startsWith(prefix) && ref.length > prefix.length) {
      return ref.slice(prefix.length);
    }
  }

  return configuredBaseBranch || 'main';
}

async function withDefaultBranchWorktree<T>(
  defaultBranch: string,
  task: (worktreeDir: string) => Promise<T>,
): Promise<T> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'monochange-post-merge-'));
  const worktreeDir = join(tempRoot, 'checkout');

  try {
    await execRequired('git', [
      'worktree',
      'add',
      '--force',
      '--detach',
      worktreeDir,
      `refs/remotes/origin/${defaultBranch}`,
    ]);

    return await task(worktreeDir);
  } finally {
    await exec('git', ['worktree', 'remove', '--force', worktreeDir], {
      ignoreReturnCode: true,
    });
    await rm(tempRoot, { force: true, recursive: true });
  }
}

export async function runPostMergeRelease(): Promise<void> {
  const inputs = readInputs();
  const publishPackagesInputs = readPublishPackagesInputs();
  const publishPackagesArgs = buildPublishPackagesArgs(publishPackagesInputs, inputs.ref);

  if (inputs.debug) {
    core.info(
      `post-merge-release inputs: ${JSON.stringify({ ...inputs, githubToken: inputs.githubToken ? '[redacted]' : '' }, null, 2)}`,
    );
  }

  if (inputs.targetBranch) {
    core.warning(
      'Input `target-branch` is deprecated and ignored: monochange release-record and tag-release do not accept a branch option.',
    );
  }

  const monochange = await resolveMonochange(inputs.setupMonochange);

  core.info(`Using monochange ${monochange.version} from ${monochange.source}`);

  const recordArgs = ['step', 'release-record', '--from', inputs.ref, '--format', 'json'];
  const tagArgs = ['step', 'tag-release', '--from', inputs.ref];
  const publishReleaseArgs = buildPublishReleaseArgs(inputs.ref);

  if (inputs.dryRun) {
    core.info(`Dry-run: would run \`${monochange.command} ${recordArgs.join(' ')}\``);
    core.info(`Dry-run: would run \`${monochange.command} ${tagArgs.join(' ')}\``);
    core.info(`Dry-run: would run \`${monochange.command} ${publishReleaseArgs.join(' ')}\``);

    if (inputs.publishPackages) {
      core.info(`Dry-run: would run \`${monochange.command} ${publishPackagesArgs.join(' ')}\``);
    }

    if (inputs.syncRelease) {
      core.info(
        `Dry-run: would run \`${monochange.command} step open-sync-request --format json\` from the default branch`,
      );
    }

    if (inputs.openNextCut) {
      core.info(
        `Dry-run: would run \`${monochange.command} step prepare-release --format json\` and \`${monochange.command} step open-release-request --format json\` from the default branch`,
      );
    }

    core.setOutput('result', 'dry-run');
    core.setOutput('tagged', 'false');
    core.setOutput('release-published', 'false');
    core.setOutput('packages-published', 'false');
    core.setOutput('published', 'false');

    return;
  }

  if (inputs.githubToken) {
    core.setSecret(inputs.githubToken);
  }

  const cliEnv = buildCliEnv(inputs.githubToken);
  const runCli = async (args: string[], cwd?: string): Promise<string> => {
    const options =
      cwd || cliEnv
        ? {
            ...(cwd ? { cwd } : {}),
            ...(cliEnv ? { env: cliEnv } : {}),
          }
        : undefined;

    return options
      ? execRequired(monochange.command, args, options)
      : execRequired(monochange.command, args);
  };

  // 1. Inspect release record
  const recordStdout = await runCli(recordArgs);
  const record = parseMixedOutput(recordStdout);

  if (!record) {
    core.info('No release record found for the given ref. Skipping.');
    core.setOutput('result', 'skipped');
    core.setOutput('tagged', 'false');
    core.setOutput('release-published', 'false');
    core.setOutput('packages-published', 'false');
    core.setOutput('published', 'false');

    return;
  }

  if (hasSyncedFromCommit(record)) {
    core.info('Release record is a synced bookkeeping commit. Skipping duplicate tagging/publish.');
    core.setOutput('result', 'skipped');
    core.setOutput('tagged', 'false');
    core.setOutput('release-published', 'false');
    core.setOutput('packages-published', 'false');
    core.setOutput('published', 'false');

    return;
  }

  // 2. Preflight explicit package refs before any tagging or provider publish.
  if (inputs.publishPackages && isNonHeadRef(inputs.ref)) {
    await preflightPublishPackagesRef({
      command: monochange.command,
      cwd: '.',
      includePublishRelease: true,
      ref: inputs.ref,
      version: monochange.version,
    });
  }

  // 3. Tag release
  await runCli(tagArgs);

  core.setOutput('tagged', 'true');

  // 4. Publish release
  try {
    await runCli(publishReleaseArgs);
    core.setOutput('release-published', 'true');
    core.setOutput('published', 'true');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    core.warning(`publish-release failed: ${message}`);
    core.setOutput('release-published', 'false');
    core.setOutput('packages-published', 'false');
    core.setOutput('published', 'false');
    core.setOutput('json', JSON.stringify(record));
    core.setOutput('result', 'failed');

    throw error instanceof Error ? error : new Error(message);
  }

  // 5. Optionally publish packages to registries
  let packagesPublished = false;

  if (inputs.publishPackages) {
    try {
      await runCli(publishPackagesArgs);
      packagesPublished = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      core.warning(`publish-packages failed: ${message}`);
      core.setOutput('packages-published', 'false');
      core.setOutput('json', JSON.stringify(record));
      core.setOutput('result', 'failed');

      throw error instanceof Error ? error : new Error(message);
    }
  }

  core.setOutput('packages-published', String(packagesPublished));

  // 6 & 7. Optional post-publish cut sync and next-cut chaining operate from
  // clean checkouts of the default branch rather than the just-merged cut.
  if (inputs.syncRelease || inputs.openNextCut) {
    const defaultBranch = await resolveDefaultBranch(inputs.baseBranch);

    await execRequired('git', [
      'fetch',
      'origin',
      `+refs/heads/${defaultBranch}:refs/remotes/origin/${defaultBranch}`,
    ]);

    await withDefaultBranchWorktree(defaultBranch, async (worktreeDir) => {
      if (inputs.syncRelease) {
        await runCli(['step', 'open-sync-request', '--format', 'json'], worktreeDir);
      }

      if (inputs.openNextCut) {
        if (inputs.syncRelease) {
          await execRequired('git', ['reset', '--hard', `refs/remotes/origin/${defaultBranch}`], {
            cwd: worktreeDir,
          });
          await execRequired('git', ['clean', '-fdx'], { cwd: worktreeDir });
        }

        try {
          await runCli(['step', 'prepare-release', '--format', 'json'], worktreeDir);
          await runCli(['step', 'open-release-request', '--format', 'json'], worktreeDir);
        } catch (error) {
          core.info(
            `open-next-cut skipped or had no pending changesets: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    });
  }

  core.setOutput('result', 'success');
  core.setOutput('json', JSON.stringify(record));
  core.info('post-merge-release completed successfully');
}
