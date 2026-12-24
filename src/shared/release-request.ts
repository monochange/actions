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

/** Run the monochange CLI in `cwd` and return its standard output. */
export type RunCli = (args: string[]) => Promise<string>;

type StepName = 'commit-release' | 'open-release-request' | 'prepare-release';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
async function recutFrom(base: string, options: ReleaseRequestOptions, run: RunCli): Promise<void> {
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

  await run(stepArgs('commit-release', recut));
}

/** Prepare and commit the release. Return `false` if there is nothing to release. */
async function prepareAndCommit(options: ReleaseRequestOptions, run: RunCli): Promise<boolean> {
  const head = await resolveCommit('HEAD', options.cwd);

  try {
    await run(stepArgs('prepare-release', options));
  } catch (error) {
    const message = errorMessage(error);

    if (NOTHING_TO_RELEASE.test(message)) {
      core.info(`Nothing to release: ${message}`);

      return false;
    }

    throw error;
  }

  try {
    await run(stepArgs('commit-release', options));
  } catch (error) {
    const base = await resolveCommit('HEAD', options.cwd);

    if (base === head || !errorMessage(error).includes(MISSING_PREPARED_RELEASE)) {
      throw error;
    }

    await recutFrom(base, options, run);
  }

  return true;
}

/**
 * Prepare, commit, and open a release request, and return the output of
 * `open-release-request`. Return `undefined` if there is nothing to release.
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

  if (await readPreparedRelease(resolved)) {
    await run(stepArgs('commit-release', resolved));
  } else if (!(await prepareAndCommit(resolved, run))) {
    return undefined;
  }

  return run(open);
}
