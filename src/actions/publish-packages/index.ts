import * as core from '@actions/core';

import { exec, execRequired } from '../../shared/exec';
import { parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';
import { buildPublishPackagesArgs, readPublishPackagesInputs } from '../../shared/publish-packages';
import { preflightPublishPackagesRef } from '../../shared/publish-ref';
import { cliDiagnostics, missingRecordSummary } from '../../shared/release-record-diagnostics';

function input(name: string, fallback = ''): string {
  return core.getInput(name).trim() || fallback;
}

function bool(name: string): boolean {
  return ['true', '1', 'yes', 'on'].includes(input(name).toLowerCase());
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

  const record = await exec(
    monochange.command,
    ['step', 'release-record', '--from', ref, '--format', 'json', '--progress-format', 'json'],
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
    core.setOutput('summary', `No monochange release record found at ${ref}.`);
    return;
  }

  if (record.exitCode !== 0) {
    const fallback = recordOutput || `monochange step release-record failed for ${ref}.`;

    throw new Error(diagnosticMessage(diagnostics) ?? fallback);
  }

  if (!parseMixedOutput(record.stdout)) {
    throw new Error(`monochange step release-record returned no release record for ${ref}.`);
  }

  const args = buildPublishPackagesArgs(publishInputs, ref);

  if (bool('dry-run')) {
    core.info(`Dry-run: would run \`${monochange.command} ${args.join(' ')}\``);
    core.setOutput('result', 'dry-run');
    core.setOutput('has-release-record', 'true');
    return;
  }

  await preflightPublishPackagesRef({
    command: monochange.command,
    cwd,
    ref,
    version: monochange.version,
  });

  const stdout = await execRequired(monochange.command, args, { cwd });
  const parsed = parseMixedOutput(stdout);
  core.setOutput('result', 'success');
  core.setOutput('has-release-record', 'true');
  core.setOutput('output-path', output);
  core.setOutput('json', JSON.stringify(parsed ?? null));
  core.setOutput('summary', stdout.slice(0, 65_536));
}
