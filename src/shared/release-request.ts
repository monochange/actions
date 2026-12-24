import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import * as core from '@actions/core';

import { DEFAULT_COHORT } from './cohort';
import { exec, execRequired } from './exec';
import { isRecord, parseMixedOutput, safeJsonParse } from './json';

/** A step found no prepared release, or one that no longer matches the checkout. */
const MISSING_PREPARED_RELEASE = 'requires a previous `PrepareRelease` step';

/** The CLI exits with 1 for every failure, so only the message tells these apart. */
const NOTHING_TO_RELEASE =
  /no markdown changesets found|no changeset files were found|no releaseable packages were found/u;

export interface ReleaseRequestOptions {
  bannerOnly?: boolean;
  cohort: string | undefined;
  cwd: string;
  format: string;
  from: string;
  pullRequestNumber?: number | undefined;
  refresh: boolean;
}

/** The outputs that describe a release request. A value the CLI doesn't report is empty. */
export interface ReleaseRequestOutputs {
  'base-branch': string;
  'head-branch': string;
  'release-request-number': string;
  'release-request-url': string;
}

/** Run the monochange CLI in `cwd` and return its standard output. */
export type RunCli = (args: string[]) => Promise<string>;

type StepName = 'commit-release' | 'open-release-request' | 'prepare-release';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function outputValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/**
 * Read the outputs from the JSON of `open-release-request`.
 *
 * Up to version 0.27.0, the CLI reports the number and URL only for a frozen cut
 * that was already open, not for a pull request that it just created or updated.
 */
export function readReleaseRequestOutputs(response: unknown): ReleaseRequestOutputs {
  const { active_cut_pr: activeCut, release_request: request } = isRecord(response) ? response : {};
  const opened = isRecord(request) ? request : {};
  const cut = isRecord(request) && isRecord(activeCut) ? activeCut : {};

  return {
    'base-branch': outputValue(opened.base_branch),
    'head-branch': outputValue(opened.head_branch),
    'release-request-number': outputValue(opened.number ?? cut.number),
    'release-request-url': outputValue(opened.url ?? cut.url),
  };
}

/**
 * The merged cut that still needs its tag. The CLI then skips every release step
 * and succeeds, but it opens no pull request.
 */
function readUntaggedCut(response: unknown): Record<string, unknown> | undefined {
  return isRecord(response) && isRecord(response.untagged_cut) ? response.untagged_cut : undefined;
}

/** Warn if the CLI skipped the release for an untagged cut, and return whether it did. */
export function warnAboutUntaggedCut(response: unknown): boolean {
  const cut = readUntaggedCut(response);

  if (!cut) {
    return false;
  }

  core.warning(
    `No release request was opened: the release cut on \`${outputValue(cut.branch)}\` is merged but not tagged. Run \`${outputValue(cut.next_command)}\` and publish the release before cutting again.`,
  );

  return true;
}

function stepArgs(step: StepName, options: ReleaseRequestOptions, format = 'json'): string[] {
  return [
    'step',
    step,
    '--format',
    format,
    ...(options.refresh ? ['--refresh'] : []),
    ...(options.pullRequestNumber === undefined
      ? []
      : ['--pull-request', String(options.pullRequestNumber)]),
    ...(options.bannerOnly ? ['--banner-only'] : []),
    ...(options.from ? ['--from', options.from] : []),
    ...(options.cohort === undefined ? [] : ['--cohort', options.cohort]),
  ];
}

/** The CLI commands that open a release request on a runner without a prepared release. */
export function releaseRequestCommands(options: ReleaseRequestOptions): string[][] {
  const open = stepArgs('open-release-request', options, options.format);

  if (options.bannerOnly) {
    return [open];
  }

  return [stepArgs('prepare-release', options), stepArgs('commit-release', options), open];
}

async function resolveCommit(ref: string, cwd: string): Promise<string> {
  const result = await exec('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd,
  });

  return result.exitCode === 0 ? result.stdout.trim() : ref;
}

/**
 * Read the release that the CLI prepared in this checkout, which its steps
 * share through this file. The preview of a dry run isn't one.
 */
async function readPreparedRelease(
  options: ReleaseRequestOptions,
): Promise<Record<string, unknown> | undefined> {
  const { cohort = DEFAULT_COHORT, cwd } = options;
  const suffix = cohort === DEFAULT_COHORT ? '' : `.${cohort}`;
  const path = join(cwd, '.monochange/local', `prepared-release-cache${suffix}.json`);
  const artifact = safeJsonParse(await readFile(path, 'utf8').catch(() => ''));

  if (!isRecord(artifact) || !isRecord(artifact.prepared_release)) {
    return undefined;
  }

  return artifact.prepared_release.dry_run === true ? undefined : artifact;
}

/**
 * Whether opening the release request would only update the banner of an open
 * frozen cut.
 *
 * `prepare-release` doesn't look for an open cut with `source_commit = "head"`.
 * Its commit would then count as a newer commit in the banner of that cut.
 */
async function isFrozenCutOpen(options: ReleaseRequestOptions, run: RunCli): Promise<boolean> {
  let output: string;

  try {
    output = await run([...stepArgs('open-release-request', options), '--dry-run']);
  } catch (error) {
    if (errorMessage(error).includes(MISSING_PREPARED_RELEASE)) {
      return false;
    }

    throw error;
  }

  const preview = parseMixedOutput(output);

  return isRecord(preview) && isRecord(preview.active_cut_pr) && preview.manifest === undefined;
}

/**
 * Prepare and commit again from `base`, which `prepare-release` checked out.
 *
 * It saves the release with the configuration of the commit that the workflow
 * checked out, and `commit-release` reads the one of `base`. The CLI rejects
 * the release if they differ. Preparing from `base` itself saves the right one.
 */
async function recutFrom(
  base: string,
  options: ReleaseRequestOptions,
  run: RunCli,
): Promise<string> {
  const { cwd } = options;
  const recut = { ...options, from: base };
  core.info(`The configuration at ${base} differs from the checkout. Preparing the cut again.`);

  // The CLI only cuts from another commit in a clean checkout, so every change
  // here belongs to the release that it just prepared.
  await execRequired('git', ['reset', '--hard', base], { cwd });
  await execRequired('git', ['clean', '-fd'], { cwd });
  await run(stepArgs('prepare-release', recut));

  // The CLI verifies the strategy itself for a numbered pull request.
  if (options.pullRequestNumber === undefined) {
    const prepared = await readPreparedRelease(recut);

    if (prepared?.cut_base_commit !== base) {
      throw new Error(
        `Cannot cut a release from ${base}: its \`monochange.toml\` does not use \`strategy = "cut"\`. Cut from a newer commit with the \`from\` input, or run again after the checks of a newer commit pass.`,
      );
    }
  }

  return run(stepArgs('commit-release', recut));
}

/**
 * Prepare and commit the release, and return the output of `commit-release`.
 * Return `undefined` if there is nothing to release.
 */
async function prepareAndCommit(
  options: ReleaseRequestOptions,
  run: RunCli,
): Promise<string | undefined> {
  const head = await resolveCommit('HEAD', options.cwd);

  try {
    await run(stepArgs('prepare-release', options));
  } catch (error) {
    const message = errorMessage(error);

    if (NOTHING_TO_RELEASE.test(message)) {
      core.info(`Nothing to release: ${message}`);

      return undefined;
    }

    throw error;
  }

  try {
    return await run(stepArgs('commit-release', options));
  } catch (error) {
    const base = await resolveCommit('HEAD', options.cwd);

    if (base === head || !errorMessage(error).includes(MISSING_PREPARED_RELEASE)) {
      throw error;
    }

    return recutFrom(base, options, run);
  }
}

/**
 * Prepare, commit, and open a release request, and return the output of the
 * last step. Return `undefined` if there is nothing to release.
 *
 * An open frozen cut only gets a new banner unless `refresh` is set. A release
 * that an earlier step prepared is not prepared again, only committed, because
 * `open-release-request` on its own commits it without its release record.
 */
export async function openReleaseRequest(
  options: ReleaseRequestOptions,
  run: RunCli,
): Promise<string | undefined> {
  if (options.bannerOnly) {
    return run(stepArgs('open-release-request', options, options.format));
  }

  // Preparing a cut moves `HEAD`, which changes what a ref like `HEAD~1` means.
  const resolved = options.from
    ? { ...options, from: await resolveCommit(options.from, options.cwd) }
    : options;
  const open = stepArgs('open-release-request', resolved, options.format);

  if (!options.refresh && (await isFrozenCutOpen(resolved, run))) {
    return run(open);
  }

  const committed = (await readPreparedRelease(resolved))
    ? await run(stepArgs('commit-release', resolved))
    : await prepareAndCommit(resolved, run);

  // `commit-release` always prints JSON, unlike `open-release-request`, so a
  // skipped release is recognized for every `format`.
  if (committed === undefined || readUntaggedCut(parseMixedOutput(committed))) {
    return committed;
  }

  return run(open);
}
