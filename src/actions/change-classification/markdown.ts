import {
  needsBreakingExplanation,
  summarizeClassification,
  type ChangeClassificationReport,
  type Finding,
  type PackageClassification,
} from './report';

const MAX_MARKDOWN_LENGTH = 60_000;

function tableCell(value: string): string {
  return value.replaceAll('|', String.raw`\|`).replaceAll('\n', ' ');
}

function htmlFragment(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', ' ');
}

interface SeverityCounts {
  breaking: number;
  minor: number;
  patch: number;
}

// Buckets each finding once by its proposed bump so `major` reads as breaking and
// informational `none` findings stay out of the release-severity counts.
function severityCounts(findings: Finding[]): SeverityCounts {
  const counts: SeverityCounts = { breaking: 0, minor: 0, patch: 0 };

  for (const finding of findings) {
    if (finding.bump === 'major') {
      counts.breaking += 1;
    } else if (finding.bump === 'minor') {
      counts.minor += 1;
    } else if (finding.bump === 'patch') {
      counts.patch += 1;
    }
  }

  return counts;
}

// Lists only the severities a package actually has, so a package without
// breaking findings never claims "0 breaking".
function severitySummary(counts: SeverityCounts, empty: string): string {
  const parts: string[] = [];

  if (counts.breaking > 0) parts.push(`🔴 ${counts.breaking} breaking`);
  if (counts.minor > 0) parts.push(`🟢 ${counts.minor} minor`);
  if (counts.patch > 0) parts.push(`⚪ ${counts.patch} patch`);

  return parts.join(', ') || empty;
}

function findingIcon(impact: string): string {
  if (impact === 'breaking') return '🔴';
  if (impact === 'additive') return '🟢';
  if (impact === 'compatible') return '⚪';

  return '🟡';
}

function impactCell(item: PackageClassification): string {
  if (item.release_impact === undefined || item.release_impact === item.compatibility_impact) {
    return tableCell(item.compatibility_impact);
  }

  return `${tableCell(item.compatibility_impact)} → ${tableCell(item.release_impact)} (release)`;
}

function findingLine(finding: Finding): string {
  const location = finding.location ? ` in \`${finding.location}\`` : '';
  const comparisons =
    finding.comparisons.length > 0 ? `; seen in ${finding.comparisons.join(', ')}` : '';

  return `- ${findingIcon(finding.impact)} **${finding.impact} / ${finding.bump}** — ${finding.summary}${location} (${finding.confidence} confidence${comparisons}; rule \`${finding.rule_id}\`, finding \`${finding.id}\`)`;
}

function shortCommit(commit: string): string {
  return commit.slice(0, 12);
}

function comparedEndpoints(report: ChangeClassificationReport): string {
  const head = report.head_commit
    ? `Head commit \`${shortCommit(report.head_commit)}\``
    : `Candidate \`${report.candidate}\``;
  const base = report.base_commit
    ? `base branch \`${report.default_branch}\` at \`${shortCommit(report.base_commit)}\``
    : `base branch \`${report.default_branch}\``;

  return `${head} was compared with ${base}.`;
}

function truncateMarkdown(markdown: string): string {
  if (markdown.length <= MAX_MARKDOWN_LENGTH) {
    return markdown;
  }

  const truncated = markdown.slice(0, MAX_MARKDOWN_LENGTH);
  const opened = truncated.split('<details>').length - 1;
  const closed = truncated.split('</details>').length - 1;
  const danglingClosers = '</details>\n\n'.repeat(Math.max(0, opened - closed));

  return `${truncated}\n\n${danglingClosers}_Report truncated. Read the action JSON output for every finding._`;
}

const BREAKING_GUIDANCE =
  'Add or update a dedicated breaking changeset with consumer migration instructions. If you believe an exception applies, cite the specific evidence and obtain review from an authorized maintainer for this PR head. Record any analyzer false positive with a reproduction.';

const BREAKING_STATUS = {
  missing: { priority: 0, heading: '⚠️ Explanation required — missing breaking changeset' },
  understated: { priority: 0, heading: '⚠️ Explanation required — understated breaking changeset' },
  review: { priority: 1, heading: '⚠️ Breaking changeset needs review' },
  matched: { priority: 2, heading: 'Breaking changeset matched' },
};

function reconciliationLines(
  report: ChangeClassificationReport,
  classification: ReturnType<typeof summarizeClassification>,
): string[] {
  const lines = ['## Breaking changeset reconciliation', ''];

  if (report.breaking_changes === undefined) {
    lines.push('This monochange CLI report does not verify breaking changeset alignment.', '');
    for (const { item, current } of classification.legacyAdvice) {
      lines.push(
        `### Advisory for \`${item.package_id}\``,
        '',
        `The package decision proposes a major bump and recommends \`${item.action}\` for its changeset.`,
        '',
        ...current
          .filter((finding) => finding.bump === 'major' && finding.impact === 'breaking')
          .map(findingLine),
        '',
        BREAKING_GUIDANCE,
        '',
      );
    }
    return lines;
  }

  if (report.breaking_changes.length === 0) {
    return [...lines, 'The CLI reported no breaking changes to reconcile.', ''];
  }

  const packages = new Map(report.packages.map((item) => [item.package_id, item]));
  for (const change of report.breaking_changes.toSorted(
    (a, b) => BREAKING_STATUS[a.status].priority - BREAKING_STATUS[b.status].priority,
  )) {
    const { heading } = BREAKING_STATUS[change.status];
    const declared =
      change.declared_bump === null ? 'none declared' : `\`${change.declared_bump}\``;

    lines.push(
      `### ${heading} for \`${change.package_id}\``,
      '',
      `Declared bump: ${declared}.`,
      '',
    );

    const findings = new Map(
      packages.get(change.package_id)?.findings.map((finding) => [finding.id, finding]),
    );
    for (const id of change.finding_ids) {
      const finding = findings.get(id);
      lines.push(finding ? findingLine(finding) : `- Finding \`${id}\` (details unavailable)`);
    }
    if (change.finding_ids.length === 0) lines.push('The CLI supplied no finding IDs.');
    lines.push('');

    if (needsBreakingExplanation(change)) {
      lines.push(BREAKING_GUIDANCE, '');
    } else if (change.status === 'review') {
      lines.push('Review the package evidence and the declared changeset for this PR head.', '');
    }
  }

  return lines;
}

export function renderChangeClassificationMarkdown(
  report: ChangeClassificationReport,
  classification = summarizeClassification(report),
): string {
  const { evidence, mainOnlyBreaking, recommendation } = classification;
  const lines = [
    '# monochange change classification',
    '',
    `**Proposed changeset bump: \`${recommendation}\`**`,
    '',
    `${comparedEndpoints(report)} Counts include findings from the net pull request comparison up to each package's proposed bump. The Impact column gives the base-branch verdict and shows the release verdict where it differs.`,
    '',
    report.packages.some((item) => item.review_required)
      ? '> ⚠️ At least one package has partial or unsupported analysis. Confirm the evidence and check for compatibility gaps.'
      : '> ✅ Every reported package has complete analysis for the selected detection level.',
    '',
  ];

  if (mainOnlyBreaking.length > 0) {
    lines.push(
      `> ℹ️ ${mainOnlyBreaking.length} package(s) break only against \`${report.default_branch}\`: their latest release never shipped the changed API, so the proposed bump stays at the release-relative verdict (${mainOnlyBreaking
        .map(({ item }) => `\`${item.package_id}\``)
        .join(', ')}).`,
      '',
    );
  }

  lines.push(
    ...reconciliationLines(report, classification),
    '## Package decisions',
    '',
    '| Package | Findings | Impact | Proposed bump | Release floor | Confidence | Completeness | Changeset |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...evidence.map(
      ({ item, current }) =>
        `| \`${tableCell(item.package_id)}\` | ${severitySummary(severityCounts(current), '—')} | ${impactCell(item)} | **${item.recommendation}** | ${item.release_floor} | ${tableCell(item.confidence)} | ${tableCell(item.completeness)} | ${tableCell(item.action)} |`,
    ),
    '',
    '## Evidence',
    '',
  );

  const packagesWithFindings = evidence.filter(({ item }) => item.findings.length > 0);

  if (packagesWithFindings.length === 0) {
    lines.push('No modeled compatibility findings were reported.', '');
  }

  for (const { item, current, capped, inherited, diagnostics } of packagesWithFindings) {
    const empty =
      current.length === 0 && capped.length === 0
        ? 'no findings in this pull request'
        : 'no release-severity findings';

    lines.push(
      '<details>',
      `<summary><code>${htmlFragment(item.package_id)}</code> — ${severitySummary(severityCounts(current), empty)}</summary>`,
      '',
      item.summary,
      '',
    );

    if (current.length > 0) lines.push(...current.map(findingLine), '');

    if (capped.length > 0) {
      lines.push(
        '**Findings above the proposed bump (release comparison or policy ceiling)**',
        '',
        ...capped.map(findingLine),
        '',
      );
    }

    if (inherited.length > 0) {
      lines.push(
        `**Unreleased changes already on \`${report.default_branch}\` (part of the release floor):**`,
        '',
        ...inherited.map(findingLine),
        '',
      );
    }

    if (diagnostics.length > 0) {
      lines.push(
        '**Diagnostic evidence outside the net pull request comparison**',
        '',
        ...diagnostics.map(findingLine),
        '',
      );
    }

    lines.push('</details>', '');
  }

  if (report.warnings.length > 0) {
    lines.push(
      '<details>',
      '<summary>Analysis warnings</summary>',
      '',
      ...report.warnings.map((warning) => `- ${warning}`),
      '',
      '</details>',
      '',
    );
  }

  lines.push(
    '_Generated by `monochange change classify`. Confirm low- and medium-confidence findings with ecosystem-specific checks before writing the final changeset._',
  );

  return truncateMarkdown(lines.join('\n'));
}
