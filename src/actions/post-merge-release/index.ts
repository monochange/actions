import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as core from '@actions/core';

import { cliEnvironment, defaultGitIdentity } from '../../shared/cli-environment';
import { stepSupportsOption } from '../../shared/cli-options';
import { DEFAULT_COHORT, isValidNamedCohortId, parseCohortFilter } from '../../shared/cohort';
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
import { cliDiagnostics, missingRecordSummary } from '../../shared/release-record-diagnostics';
import {
  openReleaseRequest,
  releaseRequestCommands,
  type ReleaseRequestOptions,
  warnAboutUntaggedCut,
} from '../../shared/release-request';

export interface PostMergeReleaseInputs {
  setupMonochange: string;
  ref: string;
  cohort: string;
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
    cohort: core.getInput('cohort'),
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

function setEmptyReleaseOutputs(): void {
  core.setOutput('cohort', '');
  core.setOutput('tags', '{}');
}

function setNonPublishingOutputs(result: 'skipped' | 'dry-run'): void {
  core.setOutput('result', result);
  core.setOutput('tagged', 'false');
  core.setOutput('release-published', 'false');
  core.setOutput('packages-published', 'false');
  core.setOutput('published', 'false');
  setEmptyReleaseOutputs();
}

function unwrapReleaseRecord(record: unknown): Record<string, unknown> {
  if (!isRecord(record)) {
    throw new Error('Malformed release record: expected an object.');
  }

  if (!Object.hasOwn(record, 'record')) {
    return record;
  }

  if (!isRecord(record.record)) {
    throw new Error('Malformed release record: expected `record` to be an object.');
  }

  return record.record;
}

function readRecordCohort(recordBody: Record<string, unknown>): string {
  if (!Object.hasOwn(recordBody, 'cohort')) {
    return DEFAULT_COHORT;
  }

  const cohort: unknown = recordBody.cohort;

  if (!isValidNamedCohortId(cohort)) {
    throw new Error(
      'Malformed release record: `cohort` must be a lowercase named cohort id and cannot be reserved (`default`, `all`, or `release`).',
    );
  }

  return cohort;
}

function readTagMap(recordBody: Record<string, unknown>): Record<string, string> {
  if (!Object.hasOwn(recordBody, 'release_targets')) {
    return {};
  }

  const targets: unknown = recordBody.release_targets;

  if (!Array.isArray(targets)) {
    throw new Error('Malformed release record: `release_targets` must be an array.');
  }

  const entries: [string, string][] = [];

  for (const target of targets) {
    if (!isRecord(target)) {
      throw new Error('Malformed release record: each release target must be an object.');
    }

    if (typeof target.tag !== 'boolean') {
      throw new Error('Malformed release record: release target `tag` must be a boolean.');
    }

    if (target.tag) {
      if (typeof target.id !== 'string' || target.id.trim() === '') {
        throw new Error(
          'Malformed release record: tagged release target `id` must be a non-empty string.',
        );
      }

      if (typeof target.tag_name !== 'string' || target.tag_name.trim() === '') {
        throw new Error(
          'Malformed release record: tagged release target `tag_name` must be a non-empty string.',
        );
      }

      entries.push([target.id, target.tag_name]);
    }
  }

  return Object.fromEntries(entries);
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

function nextCutRequest(cwd: string, cohort: string | undefined): ReleaseRequestOptions {
  return { cohort, cwd, format: 'json', from: '', refresh: false };
}

/**
 * The cohort to cut next. A release record omits the default cohort, which a
 * repository with cohorts must name, and an older CLI has no `--cohort` at all.
 */
async function resolveNextCutCohort(
  command: string,
  recordCohort: string,
): Promise<string | undefined> {
  if (recordCohort !== DEFAULT_COHORT) {
    return recordCohort;
  }

  return (await stepSupportsOption(command, 'open-release-request', '--cohort'))
    ? DEFAULT_COHORT
    : undefined;
}

export async function runPostMergeRelease(): Promise<void> {
  const inputs = readInputs();
  let cohortFilter: string | undefined;

  try {
    cohortFilter = parseCohortFilter(inputs.cohort);
  } catch (error) {
    setEmptyReleaseOutputs();
    throw error;
  }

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

  const recordArgs = [
    'step',
    'release-record',
    '--from',
    inputs.ref,
    '--format',
    'json',
    '--progress-format',
    'json',
  ];
  const tagArgs = ['step', 'tag-release', '--from', inputs.ref];
  const publishReleaseArgs = buildPublishReleaseArgs(inputs.ref);

  if (inputs.dryRun) {
    core.info(`Dry-run: would run \`${monochange.command} ${recordArgs.join(' ')}\``);
    core.info(`Dry-run: would run \`${monochange.command} ${tagArgs.join(' ')}\``);
    core.info(`Dry-run: would run \`${monochange.command} ${publishReleaseArgs.join(' ')}\``);

    if (cohortFilter) {
      core.info(`Dry-run: would skip unless the release record cohort matches \`${cohortFilter}\``);
    }

    if (inputs.publishPackages) {
      core.info(`Dry-run: would run \`${monochange.command} ${publishPackagesArgs.join(' ')}\``);
    }

    if (inputs.syncRelease) {
      core.info(
        `Dry-run: would run \`${monochange.command} step open-sync-request --format json\` from the default branch`,
      );
    }

    if (inputs.openNextCut) {
      const commands = releaseRequestCommands(nextCutRequest('.', undefined))
        .map((args) => `\`${monochange.command} ${args.join(' ')}\``)
        .join(', ');
      core.info(
        `Dry-run: would run ${commands} from the default branch, with the cohort of the published release`,
      );
    }

    setNonPublishingOutputs('dry-run');

    return;
  }

  if (inputs.githubToken) {
    core.setSecret(inputs.githubToken);
  }

  const runCli = async (
    args: string[],
    cwd?: string,
    identity?: Record<string, string>,
  ): Promise<string> => {
    const env = cliEnvironment(inputs.githubToken, identity);

    return cwd || env
      ? execRequired(monochange.command, args, { ...(cwd ? { cwd } : {}), ...(env ? { env } : {}) })
      : execRequired(monochange.command, args);
  };

  // 1. Inspect release record
  let record: unknown;

  try {
    record = parseMixedOutput(await runCli(recordArgs));
  } catch (error) {
    if (!(error instanceof Error) || !missingRecordSummary(cliDiagnostics(error.message))) {
      setEmptyReleaseOutputs();
      throw error;
    }

    record = null;
  }

  if (record === null) {
    core.info('No release record found for the given ref. Skipping.');
    setNonPublishingOutputs('skipped');

    return;
  }

  if (hasSyncedFromCommit(record)) {
    core.info('Release record is a synced bookkeeping commit. Skipping duplicate tagging/publish.');
    setNonPublishingOutputs('skipped');

    return;
  }

  let recordBody: Record<string, unknown> = {};
  let recordCohort = DEFAULT_COHORT;

  try {
    recordBody = unwrapReleaseRecord(record);
    recordCohort = readRecordCohort(recordBody);
  } catch (error) {
    setEmptyReleaseOutputs();
    throw error;
  }

  if (cohortFilter && cohortFilter !== recordCohort) {
    core.info(
      `Release record cohort \`${recordCohort}\` does not match requested cohort \`${cohortFilter}\`. Skipping tagging and publishing.`,
    );
    setNonPublishingOutputs('skipped');

    return;
  }

  let tagMap: Record<string, string> = {};

  try {
    tagMap = readTagMap(recordBody);
  } catch (error) {
    setEmptyReleaseOutputs();
    throw error;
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
    setEmptyReleaseOutputs();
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
      setEmptyReleaseOutputs();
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
      const identity = await defaultGitIdentity(worktreeDir);
      const runInWorktree = async (args: string[]): Promise<string> =>
        runCli(args, worktreeDir, identity);

      if (inputs.syncRelease) {
        await runInWorktree(['step', 'open-sync-request', '--format', 'json']);
      }

      if (inputs.openNextCut) {
        if (inputs.syncRelease) {
          await execRequired('git', ['reset', '--hard', `refs/remotes/origin/${defaultBranch}`], {
            cwd: worktreeDir,
          });
          await execRequired('git', ['clean', '-fdx'], { cwd: worktreeDir });
        }

        // The release is already published, so a failed follow-up must not fail
        // the run, but it must not pass for an empty cut either.
        try {
          const cohort = await resolveNextCutCohort(monochange.command, recordCohort);
          const output = await openReleaseRequest(
            nextCutRequest(worktreeDir, cohort),
            runInWorktree,
          );
          warnAboutUntaggedCut(parseMixedOutput(output ?? ''));
        } catch (error) {
          core.warning(
            `open-next-cut failed after the release was published: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    });
  }

  core.setOutput('result', 'success');
  core.setOutput('cohort', recordCohort);
  core.setOutput('tags', JSON.stringify(tagMap));
  core.setOutput('json', JSON.stringify(record));
  core.info('post-merge-release completed successfully');
}
