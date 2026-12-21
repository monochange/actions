import * as core from '@actions/core';

import { exec, execRequired } from '../../shared/exec';
import { parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';
import { buildPublishPackagesArgs, readPublishPackagesInputs } from '../../shared/publish-packages';

function input(name: string, fallback = ''): string {
  return core.getInput(name).trim() || fallback;
}

function bool(name: string): boolean {
  return ['true', '1', 'yes', 'on'].includes(input(name).toLowerCase());
}

function isMissingReleaseRecord(output: string): boolean {
  return /(?:no|not found|missing).*release record|release record.*(?:not found|missing)/i.test(
    output,
  );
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
      `publish-packages ref \`${ref}\` is not applied yet: the installed monochange CLI does not support \`--from\` for publish-packages. It will be forwarded as \`--from\` once the CLI supports it.`,
    );
  }

  const record = await exec(
    monochange.command,
    ['step', 'release-record', '--from', ref, '--format', 'json'],
    { cwd, ignoreReturnCode: true },
  );
  const recordOutput = record.stdout.trim() || record.stderr.trim();

  if (record.exitCode !== 0) {
    if (!isMissingReleaseRecord(recordOutput)) {
      throw new Error(recordOutput || `monochange step release-record failed for ${ref}.`);
    }

    if (failIfMissing) {
      throw new Error(recordOutput);
    }

    core.info(recordOutput);
    core.setOutput('result', 'skipped');
    core.setOutput('has-release-record', 'false');
    core.setOutput('json', 'null');
    core.setOutput('summary', `No monochange release record found at ${ref}.`);
    return;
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
