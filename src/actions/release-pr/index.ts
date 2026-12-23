import * as core from '@actions/core';

import { DEFAULT_COHORT, isValidNamedCohortId, parseCohortFilter } from '../../shared/cohort';
import { exec, execRequired, type ExecResult } from '../../shared/exec';
import * as github from '../../shared/github';
import { isRecord, parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';

type MinimumPermission = 'admin' | 'maintain' | 'push' | 'write';

const ADVERTISED_LONG_OPTION_LINE =
  /^[ \t]+(?:-[A-Za-z0-9],\s*)?(--[A-Za-z0-9][A-Za-z0-9_-]*)(?=$|[ \t=])/u;

type CommentRefreshTrigger =
  | {
      fromComment: false;
      refresh: boolean;
    }
  | {
      fromComment: true;
      pullRequestNumber: number;
      refresh: true;
    };

interface CommentRefreshCapabilityOptions {
  cohort: string | undefined;
  command: string;
  cwd: string;
  pullRequestNumber: number;
  refreshCommand: string;
  version: string;
}

const ALLOWED_ROLES: Readonly<Record<MinimumPermission, readonly string[]>> = {
  admin: ['admin'],
  maintain: ['admin', 'maintain'],
  push: ['admin', 'maintain', 'write', 'push'],
  write: ['admin', 'maintain', 'write', 'push'],
};

export interface ReleasePrInputs {
  setupMonochange: string;
  format: string;
  dryRun: boolean;
  githubToken: string;
  workingDirectory: string;
  debug: boolean;
  refresh: boolean;
  bannerOnly: boolean;
  cohort: string;
  from: string;
  refreshCommand: string;
  minimumReviewerPermission: MinimumPermission;
}

function parseMinimumPermission(raw: string): MinimumPermission {
  const value = raw.trim().toLowerCase();

  if (value === '') {
    return 'maintain';
  }

  if (value === 'admin' || value === 'maintain' || value === 'push' || value === 'write') {
    return value;
  }

  throw new Error(
    `Input \`minimum-reviewer-permission\` must be one of admin, maintain, write, or push. Received \`${raw.trim()}\`.`,
  );
}

function readInputs(): ReleasePrInputs {
  return {
    bannerOnly: getBoolean('banner-only'),
    cohort: core.getInput('cohort').trim(),
    debug: getBoolean('debug'),
    dryRun: getBoolean('dry-run'),
    format: core.getInput('format').trim() || 'json',
    from: core.getInput('from').trim(),
    githubToken: core.getInput('github-token').trim(),
    minimumReviewerPermission: parseMinimumPermission(core.getInput('minimum-reviewer-permission')),
    refresh: getBoolean('refresh'),
    refreshCommand: core.getInput('refresh-command').trim() || '/refresh',
    setupMonochange: core.getInput('setup-monochange').trim() || 'true',
    workingDirectory: core.getInput('working-directory').trim() || '.',
  };
}

function getBoolean(name: string): boolean {
  const value = core.getInput(name).trim().toLowerCase();

  return ['true', '1', 'yes', 'on'].includes(value);
}

function parseAdvertisedLongOptions(helpOutput: string): ReadonlySet<string> {
  const advertised = new Set<string>();

  for (const line of helpOutput.split(/\r?\n/u)) {
    const option = ADVERTISED_LONG_OPTION_LINE.exec(line)?.[1];

    if (option !== undefined) {
      advertised.add(option);
    }
  }

  return advertised;
}

async function resolveCommentRefreshTrigger(
  inputs: ReleasePrInputs,
): Promise<CommentRefreshTrigger> {
  const context = (github as { context?: typeof github.context }).context;

  if (context?.eventName !== 'issue_comment') {
    return { fromComment: false, refresh: inputs.refresh };
  }

  if (!context.payload.issue?.pull_request) {
    throw new Error(
      'This workflow was triggered by an issue comment, but the issue is not a pull request.',
    );
  }

  const comment: unknown = context.payload.comment;
  const commentBody = isRecord(comment) && typeof comment.body === 'string' ? comment.body : '';

  if (!commentBody.includes(inputs.refreshCommand)) {
    throw new Error(
      `This workflow was triggered by a pull request comment, but the comment does not contain \`${inputs.refreshCommand}\`.`,
    );
  }

  if (!inputs.githubToken) {
    throw new Error(
      'Input `github-token` is required to authorize `/refresh` pull request comments.',
    );
  }

  const octokit = github.getOctokit(inputs.githubToken);
  const { owner, repo } = context.repo;
  const actor = context.actor;
  const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({
    owner,
    repo,
    username: actor,
  });

  // GitHub maps maintain to `permission: "write"` with `role_name: "maintain"`.
  // Prefer `role_name` when present so maintain and write are distinguished accurately.
  const actorRole = data.role_name || data.permission;
  const allowedRoles = ALLOWED_ROLES[inputs.minimumReviewerPermission];

  if (!allowedRoles.includes(actorRole)) {
    throw new Error(
      `Actor \`${actor}\` has \`${actorRole}\` permission, which does not meet required \`${inputs.minimumReviewerPermission}\` permission for \`${inputs.refreshCommand}\`.`,
    );
  }

  const issueNumber: unknown = context.payload.issue.number;

  if (typeof issueNumber !== 'number' || !Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
    throw new Error(
      'This workflow was triggered by an authorized pull request comment, but GitHub context.payload.issue.number must be a positive safe integer.',
    );
  }

  return { fromComment: true, pullRequestNumber: issueNumber, refresh: true };
}

function commentRefreshSupportError(
  options: CommentRefreshCapabilityOptions,
  reason: string,
): Error {
  const cohortSupport = options.cohort === undefined ? '' : ' and `--cohort <id>`';

  return new Error(
    `Cannot scope authorized \`${options.refreshCommand}\` refresh for pull request #${options.pullRequestNumber} with monochange ${options.version}: ${reason}. Upgrade monochange to a release that supports \`step open-release-request --refresh --pull-request <n>\`${cohortSupport}. Refusing to fall back to an unscoped refresh.`,
  );
}

async function resolveCommentRefreshPullRequestNumber(
  options: CommentRefreshCapabilityOptions,
): Promise<number | undefined> {
  let result: ExecResult;

  try {
    result = await exec(options.command, ['step', 'open-release-request', '--help'], {
      cwd: options.cwd,
      ignoreReturnCode: true,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw commentRefreshSupportError(
      options,
      `\`step open-release-request --help\` failed: ${detail}`,
    );
  }

  if (result.exitCode !== 0) {
    throw commentRefreshSupportError(
      options,
      `\`step open-release-request --help\` exited with code ${result.exitCode}`,
    );
  }

  const advertised = parseAdvertisedLongOptions(`${result.stdout}\n${result.stderr}`);
  const required = ['--refresh', '--pull-request'];

  if (options.cohort !== undefined) {
    required.push('--cohort');
  }

  const missing = required.filter((option) => !advertised.has(option));

  if (missing.length === 0) {
    return options.pullRequestNumber;
  }

  if (
    options.cohort === undefined &&
    advertised.has('--refresh') &&
    !advertised.has('--cohort') &&
    !advertised.has('--pull-request')
  ) {
    return undefined;
  }

  const missingOptions = missing.map((option) => `\`${option}\``).join(', ');

  throw commentRefreshSupportError(
    options,
    `\`step open-release-request --help\` does not advertise ${missingOptions}`,
  );
}

export async function runReleasePr(): Promise<void> {
  try {
    await runReleasePrAction();
  } catch (error) {
    core.setOutput('cohort', '');
    throw error;
  }
}

async function runReleasePrAction(): Promise<void> {
  const inputs = readInputs();
  const cohort = parseCohortFilter(inputs.cohort);
  const refresh = await resolveCommentRefreshTrigger(inputs);

  if (inputs.debug) {
    core.info(
      `release-pr inputs: ${JSON.stringify({ ...inputs, githubToken: '[redacted]', refresh: refresh.refresh }, null, 2)}`,
    );
  }

  const monochange = await resolveMonochange(inputs.setupMonochange);

  core.info(`Using monochange ${monochange.version} from ${monochange.source}`);

  const scopedPullRequestNumber = refresh.fromComment
    ? await resolveCommentRefreshPullRequestNumber({
        cohort,
        command: monochange.command,
        cwd: inputs.workingDirectory,
        pullRequestNumber: refresh.pullRequestNumber,
        refreshCommand: inputs.refreshCommand,
        version: monochange.version,
      })
    : undefined;

  const args = ['step', 'open-release-request', '--format', inputs.format];

  if (refresh.refresh) {
    args.push('--refresh');
  }

  if (scopedPullRequestNumber !== undefined) {
    args.push('--pull-request', String(scopedPullRequestNumber));
  }

  if (inputs.bannerOnly) {
    args.push('--banner-only');
  }

  if (inputs.from) {
    args.push('--from', inputs.from);
  }

  if (cohort !== undefined) {
    args.push('--cohort', cohort);
  }

  if (inputs.dryRun) {
    core.info(`Dry-run: would run \`${monochange.command} ${args.join(' ')}\``);
    core.setOutput('result', 'dry-run');
    core.setOutput('head-branch', '');
    core.setOutput('base-branch', '');
    core.setOutput('release-request-number', '');
    core.setOutput('release-request-url', '');
    core.setOutput('json', 'null');
    core.setOutput('cohort', '');

    return;
  }

  if (inputs.githubToken) {
    core.setSecret(inputs.githubToken);
  }

  const stdout = await execRequired(monochange.command, args, {
    cwd: inputs.workingDirectory,
    ...(inputs.githubToken
      ? {
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(
                (entry): entry is [string, string] => entry[1] !== undefined,
              ),
            ),
            GITHUB_TOKEN: inputs.githubToken,
          },
        }
      : {}),
  });
  const parsed = parseMixedOutput(stdout);
  const parsedRecord = isRecord(parsed) ? parsed : undefined;
  const responseCohort = readResponseCohort(parsedRecord);

  if (cohort !== undefined && responseCohort !== undefined && responseCohort !== cohort) {
    throw new Error(
      `Conflicting cohort from monochange step open-release-request: response cohort \`${responseCohort}\` does not match requested cohort \`${cohort}\`.`,
    );
  }

  core.setOutput('result', 'success');
  core.setOutput('json', JSON.stringify(parsedRecord ?? null));
  core.setOutput('head-branch', parsedRecord?.headBranch ?? '');
  core.setOutput('base-branch', parsedRecord?.baseBranch ?? '');
  core.setOutput(
    'release-request-number',
    typeof parsedRecord?.number === 'number' || typeof parsedRecord?.number === 'string'
      ? String(parsedRecord.number)
      : '',
  );
  core.setOutput('release-request-url', parsedRecord?.url ?? '');
  core.setOutput('cohort', cohort ?? responseCohort ?? '');

  core.info('release-pr completed successfully');
}

function readResponseCohort(parsedRecord: Record<string, unknown> | undefined): string | undefined {
  if (parsedRecord === undefined || !Object.hasOwn(parsedRecord, 'cohort')) {
    return undefined;
  }

  const raw: unknown = parsedRecord.cohort;

  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }

  if (typeof raw !== 'string' || (raw !== DEFAULT_COHORT && !isValidNamedCohortId(raw))) {
    throw new Error(
      'Malformed `cohort` in monochange step open-release-request response: expected a lowercase named cohort id or `default`.',
    );
  }

  return raw;
}
