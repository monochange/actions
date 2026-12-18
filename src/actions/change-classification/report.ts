import { isRecord } from '../../shared/json';

const SEVERITY = { none: 0, patch: 1, minor: 2, major: 3 } as const;
type Severity = keyof typeof SEVERITY;

export interface Finding {
  bump: Severity;
  comparisons: string[];
  confidence: string;
  id: string;
  impact: string;
  location?: string | undefined;
  rule_id: string;
  summary: string;
}

export interface PackageClassification {
  action: string;
  compatibility_impact: string;
  completeness: string;
  confidence: string;
  findings: Finding[];
  package_id: string;
  pull_request_changes?: boolean | undefined;
  release_floor: Severity;
  release_impact?: string | undefined;
  recommendation: Severity;
  review_required: boolean;
  summary: string;
}

type BreakingChangeStatus = 'missing' | 'understated' | 'matched' | 'review';

export interface BreakingChange {
  package_id: string;
  status: BreakingChangeStatus;
  declared_bump: string | null;
  finding_ids: string[];
}

export interface ChangeClassificationReport {
  base_commit?: string | undefined;
  breaking_changes?: BreakingChange[] | undefined;
  candidate: string;
  default_branch: string;
  head_commit?: string | undefined;
  packages: PackageClassification[];
  recommendation: Severity;
  schema_version: string;
  skipped?: boolean | undefined;
  summary?: string | undefined;
  warnings: string[];
}

function isSeverity(value: unknown): value is Severity {
  return value === 'none' || value === 'patch' || value === 'minor' || value === 'major';
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];

  if (typeof value !== 'string') {
    throw new Error(`monochange classification field \`${key}\` must be a string.`);
  }

  return value;
}

function requiredSeverity(record: Record<string, unknown>, key: string): Severity {
  const value = record[key];

  if (!isSeverity(value)) {
    throw new Error(`monochange classification field \`${key}\` has an invalid severity.`);
  }

  return value;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((item): item is string => typeof item === 'string');
}

function readFinding(value: unknown): Finding {
  if (!isRecord(value)) {
    throw new Error('monochange classification findings must be objects.');
  }

  return {
    bump: requiredSeverity(value, 'bump'),
    comparisons: stringArray(value.comparisons),
    confidence: requiredString(value, 'confidence'),
    id: requiredString(value, 'id'),
    impact: requiredString(value, 'impact'),
    rule_id: requiredString(value, 'rule_id'),
    ...(typeof value.location === 'string' ? { location: value.location } : {}),
    summary: requiredString(value, 'summary'),
  };
}

function readPackage(value: unknown): PackageClassification {
  if (!isRecord(value) || !isRecord(value.decision) || !Array.isArray(value.findings)) {
    throw new Error('monochange classification packages must contain decisions and findings.');
  }

  const decision = value.decision;
  const recommendation = requiredSeverity(value, 'recommendation');
  const proposal = isSeverity(decision.proposed_changeset_bump)
    ? decision.proposed_changeset_bump
    : recommendation;

  return {
    action: requiredString(value, 'action'),
    compatibility_impact: requiredString(value.decision, 'compatibility_impact'),
    completeness: requiredString(value.decision, 'completeness'),
    confidence: requiredString(value.decision, 'confidence'),
    findings: value.findings.map(readFinding),
    package_id: requiredString(value, 'package_id'),
    pull_request_changes:
      typeof decision.pull_request_changes === 'boolean'
        ? decision.pull_request_changes
        : undefined,
    release_floor: requiredSeverity(value.decision, 'release_floor'),
    ...(typeof value.decision.release_impact === 'string'
      ? { release_impact: value.decision.release_impact }
      : {}),
    recommendation: decision.pull_request_changes === false ? 'none' : proposal,
    review_required: value.decision.review_required === true,
    summary: requiredString(value, 'summary'),
  };
}

function readBreakingChanges(value: unknown): BreakingChange[] {
  if (!Array.isArray(value)) {
    throw new Error('monochange classification field `breaking_changes` must be an array.');
  }

  return value.map((entry: unknown) => {
    if (!isRecord(entry)) {
      throw new Error('monochange classification `breaking_changes` entries must be objects.');
    }

    const { status, declared_bump, finding_ids } = entry;

    if (
      status !== 'missing' &&
      status !== 'understated' &&
      status !== 'matched' &&
      status !== 'review'
    ) {
      throw new Error('monochange classification `breaking_changes` entry has an invalid status.');
    }

    if (declared_bump !== null && typeof declared_bump !== 'string') {
      throw new Error(
        'monochange classification `breaking_changes` entry must have a string or null `declared_bump`.',
      );
    }

    if (
      !Array.isArray(finding_ids) ||
      !finding_ids.every((id): id is string => typeof id === 'string')
    ) {
      throw new Error(
        'monochange classification `breaking_changes` entry must have a string array of `finding_ids`.',
      );
    }

    return { package_id: requiredString(entry, 'package_id'), status, declared_bump, finding_ids };
  });
}

export function readChangeClassificationReport(value: unknown): ChangeClassificationReport {
  if (
    !isRecord(value) ||
    typeof value.schema_version !== 'string' ||
    !/^\d+\.\d+$/u.test(value.schema_version) ||
    !Array.isArray(value.packages)
  ) {
    throw new Error(
      'monochange did not return a supported change-classification report. Use a monochange version that emits change classification schema version 0.1 or newer.',
    );
  }

  return {
    ...(typeof value.base_commit === 'string' ? { base_commit: value.base_commit } : {}),
    ...(Object.hasOwn(value, 'breaking_changes')
      ? { breaking_changes: readBreakingChanges(value.breaking_changes) }
      : {}),
    candidate: requiredString(value, 'candidate'),
    default_branch: requiredString(value, 'default_branch'),
    ...(typeof value.head_commit === 'string' ? { head_commit: value.head_commit } : {}),
    packages: value.packages.map(readPackage),
    recommendation: requiredSeverity(value, 'recommendation'),
    schema_version: value.schema_version,
    skipped: value.skipped === true,
    summary: typeof value.summary === 'string' && value.summary ? value.summary : undefined,
    warnings: stringArray(value.warnings),
  };
}

const NET_COMPARISONS = new Set(['pull_request', 'pullRequest']);
const RELEASE_COMPARISONS = new Set(['release', 'release_to_default', 'releaseToDefault']);

function classifyEvidence(item: PackageClassification) {
  const current: Finding[] = [];
  const capped: Finding[] = [];
  const inherited: Finding[] = [];
  const diagnostics: Finding[] = [];

  for (const finding of item.findings) {
    if (
      item.pull_request_changes !== false &&
      finding.comparisons.some((comparison) => NET_COMPARISONS.has(comparison))
    ) {
      const evidence = SEVERITY[finding.bump] > SEVERITY[item.recommendation] ? capped : current;
      evidence.push(finding);
    } else if (
      finding.comparisons.length > 0 &&
      finding.comparisons.every((comparison) => RELEASE_COMPARISONS.has(comparison))
    ) {
      inherited.push(finding);
    } else {
      diagnostics.push(finding);
    }
  }

  return { item, current, capped, inherited, diagnostics };
}

export function needsBreakingExplanation(change: BreakingChange): boolean {
  return change.status === 'missing' || change.status === 'understated';
}

function isBreakingFinding(finding: Finding): boolean {
  return finding.bump === 'major' && finding.impact === 'breaking';
}

export function summarizeClassification(report: ChangeClassificationReport) {
  const evidence = report.packages.map(classifyEvidence);
  const proposed = report.packages.filter((item) => item.recommendation !== 'none');
  const recommendation = proposed.reduce<Severity>(
    (highest, item) =>
      SEVERITY[item.recommendation] > SEVERITY[highest] ? item.recommendation : highest,
    'none',
  );
  const mainOnlyBreaking = evidence.filter(
    ({ item, capped }) =>
      item.release_impact !== undefined &&
      item.release_impact !== 'breaking' &&
      capped.some(isBreakingFinding),
  );
  const releaseBreaking = evidence.some(
    ({ item, current }) => item.release_impact === 'breaking' && current.some(isBreakingFinding),
  );
  const legacyAdvice =
    report.breaking_changes === undefined
      ? evidence.filter(
          ({ item, current }) =>
            (item.action === 'create' || item.action === 'update') &&
            (item.release_impact === undefined || item.release_impact === 'breaking') &&
            current.some(isBreakingFinding),
        )
      : [];
  const breakingChanges = report.breaking_changes ?? [];

  return {
    evidence,
    recommendation,
    proposedCount: proposed.length,
    mainOnlyBreaking,
    releaseBreaking,
    legacyAdvice,
    breakingChanges,
    explanationRequired: breakingChanges.some(needsBreakingExplanation),
    reviewRequired:
      report.packages.some((item) => item.review_required) ||
      breakingChanges.some((change) => change.status !== 'matched') ||
      legacyAdvice.length > 0,
  };
}
