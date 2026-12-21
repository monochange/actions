import { exec } from './exec';

export interface PublishRefPreflightOptions {
  command: string;
  cwd: string;
  ref: string;
  version: string;
  includePublishRelease?: boolean;
}

export function isNonHeadRef(ref: string): boolean {
  return ref !== 'HEAD';
}

export function buildPublishReleaseArgs(ref: string): string[] {
  const args = ['step', 'publish-release'];

  if (isNonHeadRef(ref)) {
    args.push('--from-ref', ref);
  }

  return args;
}

function helpListsFlag(output: string, flag: string): boolean {
  return new RegExp(`${flag}(?![A-Za-z0-9_-])`).test(output);
}

interface StepFlagRequirement {
  flag: string;
  purpose: string;
  step: string;
}

async function requireStepFlagSupport(
  options: PublishRefPreflightOptions,
  requirement: StepFlagRequirement,
): Promise<void> {
  const { flag, purpose, step } = requirement;
  const result = await exec(options.command, ['step', step, '--help'], {
    cwd: options.cwd,
    ignoreReturnCode: true,
  });
  const help = `${result.stdout}\n${result.stderr}`;

  if (result.exitCode === 0 && helpListsFlag(help, flag)) {
    return;
  }

  throw new Error(
    `The resolved ${options.version} binary does not support \`step ${step} ${flag} <ref>\`, which is required ${purpose} for ref \`${options.ref}\`. Upgrade monochange to a release that supports \`${step} ${flag}\`, or check out \`${options.ref}\` and run with ref: HEAD. Refusing to fall back to publishing HEAD for a different ref.`,
  );
}

async function resolveCommit(ref: string, cwd: string): Promise<string> {
  const result = await exec('git', ['rev-parse', '--verify', `${ref}^{commit}`], {
    cwd,
    ignoreReturnCode: true,
  });

  if (result.exitCode !== 0 || result.stdout.trim() === '') {
    throw new Error(
      `Could not resolve ref \`${ref}\` to a commit before publishing. Check out \`${ref}\` before running the action, or use ref: HEAD.`,
    );
  }

  return result.stdout.trim();
}

export async function preflightPublishPackagesRef(
  options: PublishRefPreflightOptions,
): Promise<void> {
  if (!isNonHeadRef(options.ref)) {
    return;
  }

  await requireStepFlagSupport(options, {
    flag: '--from',
    purpose: 'to publish packages',
    step: 'publish-packages',
  });

  if (options.includePublishRelease) {
    await requireStepFlagSupport(options, {
      flag: '--from-ref',
      purpose: 'to publish the provider release',
      step: 'publish-release',
    });
  }

  const selectedCommit = await resolveCommit(options.ref, options.cwd);
  const headCommit = await resolveCommit('HEAD', options.cwd);

  if (selectedCommit === headCommit) {
    return;
  }

  throw new Error(
    `ref \`${options.ref}\` resolves to commit ${selectedCommit.slice(0, 7)} but the current checkout HEAD is ${headCommit.slice(0, 7)}; monochange publish-packages requires the checkout HEAD to match the requested ref and never checks out a different revision. Check out \`${options.ref}\` first (for example with actions/checkout using ref: ${options.ref}), or use ref: HEAD to publish the checked-out commit. Refusing to tag or publish a different ref.`,
  );
}
