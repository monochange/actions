import * as core from '@actions/core';

import { execRequired } from '../../shared/exec';
import { isRecord, parseMixedOutput } from '../../shared/json';
import { resolveMonochange } from '../../shared/monochange-cli';
import { readReleaseRequestOutputs, warnAboutUntaggedCut } from '../../shared/release-request';

function input(name: string, fallback = ''): string {
  return core.getInput(name).trim() || fallback;
}

function bool(name: string): boolean {
  return ['true', '1', 'yes', 'on'].includes(input(name).toLowerCase());
}

export async function runOpenReleaseRequest(): Promise<void> {
  const monochange = await resolveMonochange(input('setup-monochange', 'true'));
  const cwd = input('working-directory', '.');
  const format = input('format', 'json');
  const args = ['step', 'open-release-request', '--format', format];

  if (bool('dry-run')) {
    core.info(`Dry-run: would run \`${monochange.command} ${args.join(' ')}\``);
    core.setOutput('result', 'dry-run');
    return;
  }

  const token = input('github-token');

  if (token) {
    core.setSecret(token);
  }

  const stdout = await execRequired(monochange.command, args, {
    cwd,
    ...(token
      ? {
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(
                (entry): entry is [string, string] => entry[1] !== undefined,
              ),
            ),
            GITHUB_TOKEN: token,
          },
        }
      : {}),
  });
  const mixed = parseMixedOutput(stdout);
  const parsed = isRecord(mixed) ? mixed : undefined;
  core.setOutput('result', warnAboutUntaggedCut(parsed) ? 'skipped' : 'success');
  core.setOutput('json', JSON.stringify(parsed ?? null));

  for (const [name, value] of Object.entries(readReleaseRequestOutputs(parsed))) {
    core.setOutput(name, value);
  }
}
