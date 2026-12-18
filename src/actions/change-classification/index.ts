import * as core from '@actions/core';
import * as github from '../../shared/github';

import { exec, execRequired } from '../../shared/exec';
import { getBooleanInput, getOptionalInput, parseRepository } from '../../shared/inputs';
import { isRecord, parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';

import { renderChangeClassificationMarkdown } from './markdown';
import {
  readChangeClassificationReport,
  summarizeClassification,
  type ChangeClassificationReport,
} from './report';

const COMMENT_MARKER = '<!-- monochange:change-classification -->';
interface ChangeClassificationInputs {
  base: string | undefined;
  dependencyPropagation: string;
  detectionLevel: string;
  githubToken: string;
  head: string | undefined;
  includeUnchanged: boolean;
  labels: string | undefined;
  packages: string | undefined;
  postComment: boolean;
  pullRequest: string | undefined;
  release: string | undefined;
  repository: string;
  setupMonochange: string;
  workingDirectory: string;
}

function input(name: string, fallback: string): string {
  return core.getInput(name).trim() || fallback;
}

function readInputs(): ChangeClassificationInputs {
  return {
    base: getOptionalInput('base'),
    dependencyPropagation: input('dependency-propagation', 'public'),
    detectionLevel: input('detection-level', 'signature'),
    githubToken: core.getInput('github-token').trim(),
    head: getOptionalInput('head'),
    includeUnchanged: getBooleanInput('include-unchanged'),
    labels: getOptionalInput('labels') ?? eventLabels(),
    packages: getOptionalInput('packages'),
    postComment: getBooleanInput('post-comment'),
    pullRequest: getOptionalInput('pull-request'),
    release: getOptionalInput('release'),
    repository: input('repository', `${github.context.repo.owner}/${github.context.repo.repo}`),
    setupMonochange: input('setup-monochange', 'true'),
    workingDirectory: input('working-directory', '.'),
  };
}

function splitList(value: string): string[] {
  return value
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Read the current pull request labels so a release pull request skips
 * classification without every caller wiring the `labels` input.
 */
function eventLabels(): string | undefined {
  const pullRequest = github.context.payload.pull_request;

  if (!isRecord(pullRequest) || !Array.isArray(pullRequest.labels)) {
    return undefined;
  }

  const names = pullRequest.labels
    .map((label: unknown) =>
      isRecord(label) && typeof label.name === 'string' ? label.name : undefined,
    )
    .filter((name: string | undefined): name is string => typeof name === 'string');

  return names.length > 0 ? names.join(',') : undefined;
}

/**
 * Compare a pull request with the branch it targets. A stacked pull request
 * would otherwise be compared with the default branch and inherit every change
 * from the branch below it.
 */
function eventBaseRef(): string | undefined {
  const base: unknown = github.context.payload.pull_request?.base;

  return isRecord(base) && typeof base.ref === 'string' && base.ref
    ? `origin/${base.ref}`
    : undefined;
}

/**
 * Classify the exact pull request head commit, so the report names the commit
 * a reviewer sees even when the checkout is GitHub's synthetic merge ref.
 */
function eventHeadSha(): string | undefined {
  const head: unknown = github.context.payload.pull_request?.head;

  return isRecord(head) && typeof head.sha === 'string' && head.sha ? head.sha : undefined;
}

/**
 * Use an event ref only when the checkout contains it. A shallow checkout
 * lacks the base branch and may lack the head commit, and classifying against
 * a missing ref would fail the job instead of falling back to auto-detection.
 */
async function checkedOutRef(
  ref: string | undefined,
  cwd: string,
  endpoint: 'base' | 'head',
): Promise<string | undefined> {
  if (!ref) return undefined;

  const result = await exec('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd,
  });

  if (result.exitCode === 0) return ref;

  core.warning(
    `Pull request ${endpoint} \`${ref}\` is not in the checkout, so change classification falls back to the default ${endpoint}. Check out with fetch-depth: 0 to classify against the pull request ${endpoint}.`,
  );

  return undefined;
}

function pullRequestNumber(explicit: string | undefined): number | undefined {
  if (explicit) {
    if (!/^\d+$/u.test(explicit) || Number(explicit) < 1) {
      throw new Error(
        `Input \`pull-request\` must be a positive integer, received \`${explicit}\`.`,
      );
    }

    return Number(explicit);
  }

  const pullRequest = github.context.payload.pull_request;

  return isRecord(pullRequest) && typeof pullRequest.number === 'number'
    ? pullRequest.number
    : undefined;
}

async function upsertComment(inputs: ChangeClassificationInputs, markdown: string): Promise<void> {
  if (!inputs.postComment) return;

  if (!inputs.githubToken) {
    core.warning('Unable to post change-classification comment: github-token is empty.');

    return;
  }

  const issueNumber = pullRequestNumber(inputs.pullRequest);

  if (!issueNumber) {
    core.warning(
      'Unable to post change-classification comment: no pull request number is available.',
    );

    return;
  }

  const { owner, repo } = parseRepository(inputs.repository);
  const octokit = github.getOctokit(inputs.githubToken);
  const { data } = await octokit.rest.issues.listComments({
    issue_number: issueNumber,
    owner,
    per_page: 100,
    repo,
  });
  const comments = data.filter(
    (comment: { body?: string | null; id: number }) =>
      typeof comment.body === 'string' && comment.body.includes(COMMENT_MARKER),
  );
  const body = `${markdown}\n\n${COMMENT_MARKER}`;
  const current = comments[0];

  const operations: Promise<unknown>[] = [];

  if (!current) {
    operations.push(
      octokit.rest.issues.createComment({ body, issue_number: issueNumber, owner, repo }),
    );
  } else if (current.body === body) {
    core.info('Change-classification comment is unchanged.');
  } else {
    operations.push(
      octokit.rest.issues.updateComment({ body, comment_id: current.id, owner, repo }),
    );
  }

  for (const comment of comments.slice(1)) {
    operations.push(octokit.rest.issues.deleteComment({ comment_id: comment.id, owner, repo }));
  }

  await Promise.all(operations);
}

async function upsertCommentSafely(
  inputs: ChangeClassificationInputs,
  markdown: string,
): Promise<void> {
  try {
    await upsertComment(inputs, markdown);
  } catch (error) {
    core.warning(
      `Unable to post change-classification comment: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Remove the classification comment when a pull request no longer needs one,
 * so a comment left from an earlier revision does not contradict a skipped run.
 */
async function deleteClassificationComment(inputs: ChangeClassificationInputs): Promise<void> {
  if (!inputs.postComment || !inputs.githubToken) return;

  const issueNumber = pullRequestNumber(inputs.pullRequest);

  if (!issueNumber) return;

  try {
    const { owner, repo } = parseRepository(inputs.repository);
    const octokit = github.getOctokit(inputs.githubToken);
    const { data } = await octokit.rest.issues.listComments({
      issue_number: issueNumber,
      owner,
      per_page: 100,
      repo,
    });

    await Promise.all(
      data
        .filter(
          (comment: { body?: string | null; id: number }) =>
            typeof comment.body === 'string' && comment.body.includes(COMMENT_MARKER),
        )
        .map(async (comment: { id: number }) =>
          octokit.rest.issues.deleteComment({ comment_id: comment.id, owner, repo }),
        ),
    );
  } catch (error) {
    core.warning(
      `Unable to remove change-classification comment: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Replace an existing classification comment when this run could not produce
 * a report, so reviewers never read a previous commit's findings as current.
 * Only an existing comment is rewritten; a failed first run posts nothing.
 */
async function markCommentStale(inputs: ChangeClassificationInputs, head: string): Promise<void> {
  if (!inputs.postComment || !inputs.githubToken) return;

  try {
    const issueNumber = pullRequestNumber(inputs.pullRequest);

    if (!issueNumber) return;

    const { owner, repo } = parseRepository(inputs.repository);
    const octokit = github.getOctokit(inputs.githubToken);
    const { data } = await octokit.rest.issues.listComments({
      issue_number: issueNumber,
      owner,
      per_page: 100,
      repo,
    });
    const current = data.find(
      (comment: { body?: string | null; id: number }) =>
        typeof comment.body === 'string' && comment.body.includes(COMMENT_MARKER),
    );

    if (!current) return;

    const body = [
      '# monochange change classification',
      '',
      `> ⚠️ Classification failed for \`${head}\`. The previous report described an earlier commit and was removed. Check the workflow logs, then re-run the job.`,
      '',
      COMMENT_MARKER,
    ].join('\n');

    await octokit.rest.issues.updateComment({ body, comment_id: current.id, owner, repo });
  } catch (error) {
    core.warning(
      `Unable to mark the change-classification comment stale: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function runChangeClassification(): Promise<void> {
  const inputs = readInputs();
  const [monochange, base, resolvedHead] = await Promise.all([
    resolveMonochange(inputs.setupMonochange),
    inputs.base !== undefined
      ? Promise.resolve(inputs.base)
      : checkedOutRef(eventBaseRef(), inputs.workingDirectory, 'base'),
    inputs.head !== undefined
      ? Promise.resolve(inputs.head)
      : checkedOutRef(eventHeadSha(), inputs.workingDirectory, 'head'),
  ]);
  const head = resolvedHead ?? 'HEAD';
  const args = [
    'change',
    'classify',
    '--format',
    'json',
    '--head',
    head,
    '--detection-level',
    inputs.detectionLevel,
    '--dependency-propagation',
    inputs.dependencyPropagation,
  ];

  if (base) args.push('--base', base);
  if (inputs.release) args.push('--release', inputs.release);
  if (inputs.includeUnchanged) args.push('--include-unchanged');
  if (inputs.labels) {
    for (const label of splitList(inputs.labels)) {
      args.push('--label', label);
    }
  }
  if (inputs.packages) {
    for (const packageId of splitList(inputs.packages)) {
      args.push('--package', packageId);
    }
  }

  core.info(`Using monochange ${monochange.version} from ${monochange.source}`);
  let parsed: unknown;
  let report: ChangeClassificationReport;

  try {
    const stdout = await execRequired(monochange.command, args, { cwd: inputs.workingDirectory });
    parsed = parseMixedOutput(stdout);
    report = readChangeClassificationReport(parsed);
  } catch (error) {
    // A comment left from an earlier push would otherwise keep describing a
    // commit the pull request no longer has.
    await markCommentStale(inputs, head);
    throw error;
  }

  if (report.skipped) {
    const summary =
      report.summary ?? 'monochange change classification was skipped for this pull request.';
    core.info(summary);
    core.setOutput('json', JSON.stringify(parsed));
    core.setOutput('markdown', '');
    core.setOutput('recommendation', report.recommendation);
    core.setOutput('breaking-changes', '[]');
    core.setOutput('explanation-required', 'false');
    core.setOutput('review-required', 'false');
    core.setOutput('summary', summary);
    core.setOutput('result', 'skipped');
    await deleteClassificationComment(inputs);
    return;
  }

  const classification = summarizeClassification(report);
  const markdown = renderChangeClassificationMarkdown(report, classification);
  const {
    breakingChanges,
    explanationRequired,
    mainOnlyBreaking,
    proposedCount,
    recommendation,
    releaseBreaking,
    reviewRequired,
  } = classification;
  const proposal =
    proposedCount === 0
      ? 'monochange proposes no changeset'
      : `monochange proposes a ${recommendation} changeset across ${proposedCount} package(s)`;
  const summary = `${proposal}${releaseBreaking ? '; breaking against the latest release' : ''}${mainOnlyBreaking.length > 0 ? `; ${mainOnlyBreaking.length} package(s) break only against ${report.default_branch}` : ''}${reviewRequired ? '; review is required' : ''}${explanationRequired ? '; breaking changeset explanation required' : ''}.`;

  core.setOutput('json', JSON.stringify(parsed));
  core.setOutput('markdown', markdown);
  core.setOutput('recommendation', recommendation);
  core.setOutput('release-breaking', String(releaseBreaking));
  core.setOutput('breaking-changes', JSON.stringify(breakingChanges));
  core.setOutput('explanation-required', String(explanationRequired));
  core.setOutput('review-required', String(reviewRequired));
  core.setOutput('summary', summary);
  await Promise.all([core.summary.addRaw(markdown).write(), upsertCommentSafely(inputs, markdown)]);
  core.setOutput('result', 'success');
}
