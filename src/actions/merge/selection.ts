import { DEFAULT_COHORT, isValidNamedCohortId } from '../../shared/cohort';
import type { GitHubClient, GitHubPullRequest, GitHubPullSummary } from '../../shared/github';
import { isRecord } from '../../shared/json';

export type ParsedPullRequestMetadata =
  | {
      kind: 'rolling';
      cohort: string;
    }
  | {
      kind: 'cut';
      cohort: string;
      cutId: string;
      headBranch: string;
      cutBaseBranch: string;
      baseBranch: string;
    };

export type PullRequestMetadataParseResult =
  | { status: 'none' }
  | { status: 'valid'; metadata: ParsedPullRequestMetadata }
  | { status: 'invalid'; reason: string };

const ROLLING_MARKER_OPEN = /<!--\s*monochange:cohort-meta(?=\s|\{|-->)/gu;
const ROLLING_MARKER_FULL = /<!--\s*monochange:cohort-meta(?=\s|\{)([\s\S]*?)-->/gu;
const CUT_MARKER_OPEN = /<!--\s*monochange:cut-meta:start(?=\s|\{|-->)/gu;
const CUT_MARKER_END = /(?<=^|\s|\}|<!--)monochange:cut-meta:end\s*-->/gu;
const CUT_MARKER_FULL =
  /<!--\s*monochange:cut-meta:start(?=\s|\{)([\s\S]*?)monochange:cut-meta:end\s*-->/gu;

export function normalizeHeadBranchPrefix(prefix: string): string {
  const normalized = prefix.trim().replace(/\/+$/u, '');

  if (!normalized) {
    throw new Error('Input `head-branch-prefix` must not be empty.');
  }

  return normalized;
}

export function extractHeadBranchSuffix(
  headRef: string,
  normalizedPrefix: string,
): string | undefined {
  const prefixWithSlash = `${normalizedPrefix}/`;

  if (!headRef.startsWith(prefixWithSlash) || headRef.length <= prefixWithSlash.length) {
    return undefined;
  }

  return headRef.slice(prefixWithSlash.length);
}

function isValidBranchSegment(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    !/\s/u.test(value) &&
    !value.includes('/') &&
    value !== '.' &&
    !value.includes('..')
  );
}

function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function parseJsonObject(
  rawPayload: string,
  markerLabel: string,
): Record<string, unknown> | string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawPayload);
  } catch {
    return `malformed JSON in ${markerLabel}`;
  }

  if (!isRecord(parsed)) {
    return `${markerLabel} must contain a JSON object`;
  }

  return parsed;
}

export function parsePullRequestMetadata(body?: string | null): PullRequestMetadataParseResult {
  const text = typeof body === 'string' ? body : '';
  const rollingOpens = [...text.matchAll(ROLLING_MARKER_OPEN)];
  const cutOpens = [...text.matchAll(CUT_MARKER_OPEN)];
  const cutEnds = [...text.matchAll(CUT_MARKER_END)];

  if (rollingOpens.length === 0 && cutOpens.length === 0 && cutEnds.length === 0) {
    return { status: 'none' };
  }

  if (rollingOpens.length > 0 && (cutOpens.length > 0 || cutEnds.length > 0)) {
    return {
      status: 'invalid',
      reason: 'conflicting rolling cohort and frozen cut metadata markers',
    };
  }

  if (rollingOpens.length > 0) {
    if (rollingOpens.length > 1) {
      return {
        status: 'invalid',
        reason: 'multiple rolling cohort metadata markers',
      };
    }

    const rollingMatches = [...text.matchAll(ROLLING_MARKER_FULL)];

    if (rollingMatches.length !== 1) {
      return {
        status: 'invalid',
        reason: 'malformed or unclosed rolling cohort metadata marker',
      };
    }

    const rawPayload = rollingMatches[0]![1]!.trim();
    const parsed = parseJsonObject(rawPayload, 'rolling cohort metadata marker');

    if (typeof parsed === 'string') {
      return { status: 'invalid', reason: parsed };
    }

    if (!Object.hasOwn(parsed, 'cohort')) {
      return {
        status: 'invalid',
        reason: 'rolling cohort metadata marker is missing `cohort`',
      };
    }

    const cohort: unknown = parsed.cohort;

    if (cohort !== DEFAULT_COHORT && !isValidNamedCohortId(cohort)) {
      return {
        status: 'invalid',
        reason: 'rolling cohort metadata `cohort` must be a lowercase named cohort id or `default`',
      };
    }

    return {
      status: 'valid',
      metadata: {
        kind: 'rolling',
        cohort,
      },
    };
  }

  if (cutOpens.length > 1 || cutEnds.length > 1) {
    return {
      status: 'invalid',
      reason: 'multiple frozen cut metadata markers',
    };
  }

  const cutMatches = [...text.matchAll(CUT_MARKER_FULL)];

  if (cutOpens.length !== 1 || cutEnds.length !== 1 || cutMatches.length !== 1) {
    return {
      status: 'invalid',
      reason: 'malformed or unclosed frozen cut metadata marker',
    };
  }

  const rawPayload = cutMatches[0]![1]!.trim();

  if (rawPayload.includes('-->')) {
    return {
      status: 'invalid',
      reason: 'malformed frozen cut metadata marker',
    };
  }

  const parsed = parseJsonObject(rawPayload, 'frozen cut metadata marker');

  if (typeof parsed === 'string') {
    return { status: 'invalid', reason: parsed };
  }

  if (!isValidBranchSegment(parsed.cut_id)) {
    return {
      status: 'invalid',
      reason: 'frozen cut metadata `cut_id` must be a single non-empty branch segment',
    };
  }

  if (!isNonEmptyTrimmedString(parsed.head_branch)) {
    return {
      status: 'invalid',
      reason: 'frozen cut metadata `head_branch` must be a non-empty string',
    };
  }

  if (!isNonEmptyTrimmedString(parsed.cut_base_branch)) {
    return {
      status: 'invalid',
      reason: 'frozen cut metadata `cut_base_branch` must be a non-empty string',
    };
  }

  if (!isNonEmptyTrimmedString(parsed.base_branch)) {
    return {
      status: 'invalid',
      reason: 'frozen cut metadata `base_branch` must be a non-empty string',
    };
  }

  let cohort = DEFAULT_COHORT;

  if (Object.hasOwn(parsed, 'cohort')) {
    if (!isValidNamedCohortId(parsed.cohort)) {
      return {
        status: 'invalid',
        reason:
          'frozen cut metadata `cohort` must be a lowercase named cohort id and cannot be reserved (`default`, `all`, or `release`)',
      };
    }

    cohort = parsed.cohort;
  }

  return {
    status: 'valid',
    metadata: {
      kind: 'cut',
      cohort,
      cutId: parsed.cut_id,
      headBranch: parsed.head_branch,
      cutBaseBranch: parsed.cut_base_branch,
      baseBranch: parsed.base_branch,
    },
  };
}

function validateMetadataMatchesPullRequest(options: {
  baseRef: string;
  headRef: string;
  metadata: ParsedPullRequestMetadata;
  normalizedPrefix: string;
}): string | undefined {
  const { baseRef, headRef, metadata, normalizedPrefix } = options;

  if (metadata.kind === 'rolling') {
    if (metadata.cohort === DEFAULT_COHORT) {
      const suffix = extractHeadBranchSuffix(headRef, normalizedPrefix);

      if (!isValidBranchSegment(suffix)) {
        return `rolling default cohort head branch \`${headRef}\` must be a single branch segment under \`${normalizedPrefix}/\``;
      }

      return undefined;
    }

    const expectedHead = `${normalizedPrefix}/${metadata.cohort}`;

    if (headRef !== expectedHead) {
      return `rolling cohort \`${metadata.cohort}\` head branch \`${headRef}\` does not match expected \`${expectedHead}\``;
    }

    return undefined;
  }

  const expectedHead =
    metadata.cohort === DEFAULT_COHORT
      ? `${normalizedPrefix}/${metadata.cutId}`
      : `${normalizedPrefix}/${metadata.cohort}/${metadata.cutId}`;

  if (metadata.headBranch !== expectedHead) {
    return `frozen cut metadata \`head_branch\` \`${metadata.headBranch}\` does not match expected \`${expectedHead}\``;
  }

  if (headRef !== metadata.headBranch) {
    return `pull request head branch \`${headRef}\` does not match frozen cut metadata \`head_branch\` \`${metadata.headBranch}\``;
  }

  if (metadata.cutBaseBranch !== baseRef) {
    return `pull request base branch \`${baseRef}\` does not match frozen cut metadata \`cut_base_branch\` \`${metadata.cutBaseBranch}\``;
  }

  return undefined;
}

function unmarkedBranchMatchesCohortShape(options: { cohort: string; suffix: string }): boolean {
  const { cohort, suffix } = options;

  if (cohort === DEFAULT_COHORT) {
    return !suffix.includes('/');
  }

  return suffix === cohort || suffix.startsWith(`${cohort}/`);
}

export function validatePullRequestCohort(options: {
  cohort: string | undefined;
  headBranchPrefix: string;
  pullRequest: Pick<GitHubPullRequest, 'number' | 'body' | 'base' | 'head'>;
}): string | undefined {
  const { cohort, headBranchPrefix, pullRequest } = options;
  const normalizedPrefix = normalizeHeadBranchPrefix(headBranchPrefix);
  const suffix = extractHeadBranchSuffix(pullRequest.head.ref, normalizedPrefix);

  if (suffix === undefined) {
    throw new Error(
      `Pull request #${pullRequest.number} head branch ${pullRequest.head.ref} does not match head branch prefix ${normalizedPrefix}/.`,
    );
  }

  const parsed = parsePullRequestMetadata(pullRequest.body);

  if (parsed.status === 'invalid') {
    throw new Error(`Pull request #${pullRequest.number} has invalid metadata: ${parsed.reason}.`);
  }

  if (parsed.status === 'none') {
    if (cohort !== undefined) {
      throw new Error(
        `Pull request #${pullRequest.number} is missing authoritative cohort metadata required for cohort \`${cohort}\`.`,
      );
    }

    return undefined;
  }

  const mismatch = validateMetadataMatchesPullRequest({
    baseRef: pullRequest.base.ref,
    headRef: pullRequest.head.ref,
    metadata: parsed.metadata,
    normalizedPrefix,
  });

  if (mismatch) {
    throw new Error(`Pull request #${pullRequest.number} failed metadata validation: ${mismatch}.`);
  }

  if (cohort !== undefined && parsed.metadata.cohort !== cohort) {
    throw new Error(
      `Pull request #${pullRequest.number} belongs to cohort \`${parsed.metadata.cohort}\`, expected \`${cohort}\`.`,
    );
  }

  return parsed.metadata.cohort;
}

export async function listAllOpenPullRequests(options: {
  octokit: GitHubClient;
  owner: string;
  repo: string;
  baseBranch: string;
}): Promise<GitHubPullSummary[]> {
  const { octokit, owner, repo, baseBranch } = options;
  const pullRequests: GitHubPullSummary[] = [];
  const seen = new Set<number>();

  for (let page = 1; ; page += 1) {
    const response = await octokit.rest.pulls.list({
      owner,
      repo,
      state: 'open',
      base: baseBranch,
      per_page: 100,
      page,
    });

    for (const pullRequest of response.data) {
      if (!seen.has(pullRequest.number)) {
        seen.add(pullRequest.number);
        pullRequests.push(pullRequest);
      }
    }

    if (response.data.length < 100) {
      break;
    }
  }

  return pullRequests;
}

function isCrossRepositoryCandidate(
  candidate: GitHubPullSummary,
  repositoryFullName: string,
): boolean {
  if (candidate.head.repo === undefined) {
    return false;
  }

  if (candidate.head.repo === null) {
    return true;
  }

  const expectedRepository = candidate.base?.repo?.full_name ?? repositoryFullName;

  return candidate.head.repo.full_name !== expectedRepository;
}

function formatCandidateList(candidates: GitHubPullSummary[]): string {
  return candidates
    .map((candidate) => `#${candidate.number} ${candidate.head.ref} ${candidate.html_url}`)
    .join(', ');
}

function formatIgnoredCrossRepositoryNote(count: number): string {
  if (count === 0) {
    return '';
  }

  return ` Ignored ${count} cross-repository pull request${count === 1 ? '' : 's'} because allow-cross-repository is false.`;
}

export function selectReleasePullRequestCandidate(options: {
  allowCrossRepository: boolean;
  baseBranch: string;
  cohort: string | undefined;
  headBranchPrefix: string;
  pullRequests: GitHubPullSummary[];
  repositoryFullName: string;
}): GitHubPullSummary {
  const {
    allowCrossRepository,
    baseBranch,
    cohort,
    headBranchPrefix,
    pullRequests,
    repositoryFullName,
  } = options;
  const normalizedPrefix = normalizeHeadBranchPrefix(headBranchPrefix);
  const eligible: { candidate: GitHubPullSummary; suffix: string }[] = [];
  let ignoredCrossRepositoryCount = 0;

  for (const candidate of pullRequests) {
    const isOpen = candidate.state === undefined || candidate.state === 'open';
    const matchesBase = candidate.base?.ref === undefined || candidate.base.ref === baseBranch;
    const suffix =
      isOpen && matchesBase
        ? extractHeadBranchSuffix(candidate.head.ref, normalizedPrefix)
        : undefined;

    if (suffix !== undefined) {
      if (!allowCrossRepository && isCrossRepositoryCandidate(candidate, repositoryFullName)) {
        ignoredCrossRepositoryCount += 1;
      } else {
        eligible.push({ candidate, suffix });
      }
    }
  }

  if (cohort === undefined) {
    if (eligible.length !== 1) {
      const candidates = eligible.map((entry) => entry.candidate);
      const candidateList = formatCandidateList(candidates);
      const crossRepoNote =
        eligible.length === 0 ? formatIgnoredCrossRepositoryNote(ignoredCrossRepositoryCount) : '';

      throw new Error(
        `Expected exactly one open release pull request targeting ${baseBranch}, found ${eligible.length}.${candidateList ? ` Candidates: ${candidateList}.` : ''}${crossRepoNote}`,
      );
    }

    return eligible[0]!.candidate;
  }

  const matches: GitHubPullSummary[] = [];

  for (const { candidate, suffix } of eligible) {
    const parsed = parsePullRequestMetadata(candidate.body);

    if (parsed.status === 'invalid') {
      throw new Error(
        `Pull request #${candidate.number} has invalid metadata while selecting cohort \`${cohort}\`: ${parsed.reason}.`,
      );
    }

    if (parsed.status === 'none') {
      if (unmarkedBranchMatchesCohortShape({ cohort, suffix })) {
        throw new Error(
          `Pull request #${candidate.number} (${candidate.head.ref}) is missing authoritative cohort metadata required for cohort \`${cohort}\`.`,
        );
      }
    } else {
      const mismatch = validateMetadataMatchesPullRequest({
        baseRef: candidate.base?.ref ?? baseBranch,
        headRef: candidate.head.ref,
        metadata: parsed.metadata,
        normalizedPrefix,
      });

      if (mismatch) {
        throw new Error(
          `Pull request #${candidate.number} failed metadata validation while selecting cohort \`${cohort}\`: ${mismatch}.`,
        );
      }

      if (parsed.metadata.cohort === cohort) {
        matches.push(candidate);
      }
    }
  }

  if (matches.length !== 1) {
    const candidateList = formatCandidateList(matches);
    const crossRepoNote =
      matches.length === 0 ? formatIgnoredCrossRepositoryNote(ignoredCrossRepositoryCount) : '';

    throw new Error(
      `Expected exactly one open release pull request for cohort \`${cohort}\` targeting ${baseBranch}, found ${matches.length}.${candidateList ? ` Candidates: ${candidateList}.` : ''}${crossRepoNote}`,
    );
  }

  return matches[0]!;
}
