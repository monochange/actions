import * as core from '@actions/core';

import { exec, execRequired } from '../../shared/exec';
import { isRecord, parseMixedOutput, safeJsonParse } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';
import { buildPublishPackagesArgs, readPublishPackagesInputs } from '../../shared/publish-packages';

const CHECK_REF = 'HEAD';
// Contract from the CLI diagnostic map (crates/monochange/src/output/diagnostic.rs):
// release.record_failed also covers malformed or unsupported records, so only
// the exact absent-record summary identifies a missing record.
const MISSING_RECORD_SUMMARY_PREFIX = 'no monochange release record found';

function input(name: string, fallback = ''): string {
  return core.getInput(name).trim() || fallback;
}

function bool(name: string): boolean {
  return ['true', '1', 'yes', 'on'].includes(input(name).toLowerCase());
}

function cliDiagnostics(stderr: string): Record<string, unknown>[] {
  const diagnostics: Record<string, unknown>[] = [];

  for (const line of stderr.split('\n')) {
    const trimmed = line.trim();

    if (trimmed.startsWith('{')) {
      const parsed = safeJsonParse(trimmed);

      if (isRecord(parsed) && parsed.event === 'diagnostic') {
        diagnostics.push(parsed);
      }
    }
  }

  return diagnostics;
}

function missingRecordSummary(diagnostics: Record<string, unknown>[]): string | undefined {
  for (const diagnostic of diagnostics) {
    const summary = diagnostic.summary;

    if (
      diagnostic.code === 'release.record_failed' &&
      typeof summary === 'string' &&
      summary.startsWith(MISSING_RECORD_SUMMARY_PREFIX)
    ) {
      return summary;
    }
  }

  return undefined;
}

function diagnosticMessage(diagnostics: Record<string, unknown>[]): string | undefined {
  for (const diagnostic of diagnostics) {
    const summary = diagnostic.summary;

    if (typeof summary === 'string' && summary.trim() !== '') {
      return summary.trim();
    }
  }

  return undefined;
}

export async function runPublishPackages(): Promise<void> {
  const monochange = await resolveMonochange(input('setup-monochange', 'true'));
  const cwd = input('working-directory', '.');
  const ref = input('ref', 'HEAD');
  const failIfMissing = bool('fail-if-missing');
  const publishInputs = readPublishPackagesInputs();
  const output = publishInputs.output;

  if (ref !== 'HEAD') {
    core.warning(
      `publish-packages ref \`${ref}\` is not applied yet: the installed monochange CLI does not support \`--from\` for publish-packages. Both the release-record check and publish-packages use HEAD; \`${ref}\` will be forwarded as \`--from\` once the CLI supports it.`,
    );
  }

  const record = await exec(
    monochange.command,
    [
      'step',
      'release-record',
      '--from',
      CHECK_REF,
      '--format',
      'json',
      '--progress-format',
      'json',
    ],
    { cwd, ignoreReturnCode: true },
  );
  const diagnostics = cliDiagnostics(record.stderr);
  const recordOutput = record.stderr.trim() || record.stdout.trim();
  const missingSummary = missingRecordSummary(diagnostics);

  if (missingSummary !== undefined) {
    if (failIfMissing) {
      throw new Error(missingSummary);
    }

    core.info(missingSummary);
    core.setOutput('result', 'skipped');
    core.setOutput('has-release-record', 'false');
    core.setOutput('json', 'null');
    core.setOutput('summary', `No monochange release record found at ${CHECK_REF}.`);
    return;
  }

  if (record.exitCode !== 0) {
    const fallback = recordOutput || `monochange step release-record failed for ${CHECK_REF}.`;

    throw new Error(diagnosticMessage(diagnostics) ?? fallback);
  }

  if (!parseMixedOutput(record.stdout)) {
    throw new Error(`monochange step release-record returned no release record for ${CHECK_REF}.`);
  }

  const args = buildPublishPackagesArgs(publishInputs);

  if (bool('dry-run')) {
    core.info(`Dry-run: would run \`${monochange.command} ${args.join(' ')}\``);
    core.setOutput('result', 'dry-run');
    core.setOutput('has-release-record', 'true');
    return;
  }

  const stdout = await execRequired(monochange.command, args, { cwd });
  const parsed = parseMixedOutput(stdout);
  core.setOutput('result', 'success');
  core.setOutput('has-release-record', 'true');
  core.setOutput('output-path', output);
  core.setOutput('json', JSON.stringify(parsed ?? null));
  core.setOutput('summary', stdout.slice(0, 65_536));
}
