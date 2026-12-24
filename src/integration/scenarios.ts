import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, expect } from 'vitest';

import { type ActionOptions, OWNER, REPO, ScratchRepository } from './scratch-repository';

export const CUT = 'strategy = "cut"';
export const CUT_FROM_HEAD = `${CUT}\n\n[source.pull_requests.cut]\nsource_commit = "head"`;
export const BOT = 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>';

function npmPackage(name: string): Record<string, string> {
  return {
    [`packages/${name}/package.json`]: `${JSON.stringify({ name, version: '1.0.0' }, null, 2)}\n`,
  };
}

export function changeset(name: string, bump = 'minor'): Record<string, string> {
  return {
    [`.changeset/${name}-${bump}.md`]: `---\n${name}: ${bump}\n---\n\n# Change ${name}\n`,
  };
}

export function config(pullRequests: string, cohorts = ''): Record<string, string> {
  const packages = ['app', 'web'].map(
    (name) => `[package.${name}]
path = "packages/${name}"
type = "npm"
changelog = "packages/${name}/CHANGELOG.md"
tag = true
release = true
`,
  );

  return {
    'monochange.toml': `${packages.join('\n')}
${cohorts}
[source]
provider = "github"
owner = "${OWNER}"
repo = "${REPO}"

[source.releases]
branches = ["main", "release/*"]

[source.pull_requests]
enabled = true
base = "main"
branch_prefix = "monochange/release"
title = "chore(release): prepare release"
${pullRequests}
`,
  };
}

/** A repository whose `main` has one pending minor change to `app`. */
export async function scratch(
  configuration: Record<string, string>,
  changesets: Record<string, string> = changeset('app'),
): Promise<ScratchRepository> {
  const repository = await ScratchRepository.create({
    '.gitignore': '.monochange/local/\n',
    'package.json': '{ "name": "root", "private": true, "workspaces": ["packages/*"] }\n',
    ...npmPackage('app'),
    ...npmPackage('web'),
    ...configuration,
    ...changesets,
  });
  repositories.push(repository);

  return repository;
}

export async function release(
  repository: ScratchRepository,
  options: ActionOptions = {},
): Promise<string> {
  const checkout = await repository.checkout();
  const result = await repository.action('release-pr', checkout, options);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.outputs.result).toBe('success');

  return checkout;
}

/** The runner's environment for a `/refresh` comment on pull request `number`. */
export function refreshComment(
  repository: ScratchRepository,
  number: number,
): Record<string, string> {
  const event = join(repository.directory, 'event.json');
  writeFileSync(
    event,
    JSON.stringify({ comment: { body: '/refresh' }, issue: { number, pull_request: {} } }),
  );

  return {
    GITHUB_ACTOR: 'maintainer',
    GITHUB_EVENT_NAME: 'issue_comment',
    GITHUB_EVENT_PATH: event,
  };
}

/** The author and committer of `branch`, and the packages in its release record. */
export async function releaseCommit(
  repository: ScratchRepository,
  branch: string,
): Promise<{ identities: string[]; record: string }> {
  const checkout = await repository.checkout(branch);
  const record = await repository.monochange(
    checkout,
    'step',
    'release-record',
    '--from',
    'HEAD',
    '--format',
    'json',
    '--jq',
    '.resolved_commit == .record_commit',
  );
  const identities = await repository.git(checkout, 'log', '-1', '--format=%an <%ae>%n%cn <%ce>');

  return { identities: identities.split('\n'), record: (record.stdout || record.stderr).trim() };
}

/** Release from a new checkout with the CLI alone, without the action under test. */
export async function releaseWithCli(
  repository: ScratchRepository,
  ...args: string[]
): Promise<void> {
  const checkout = await repository.checkout();
  await repository.git(checkout, 'config', 'user.name', 'Setup');
  await repository.git(checkout, 'config', 'user.email', 'setup@example.invalid');

  for (const step of ['prepare-release', 'commit-release', 'open-release-request']) {
    const result = await repository.monochange(checkout, 'step', step, ...args);
    expect(result.status, result.stderr).toBe(0);
  }
}

const repositories: ScratchRepository[] = [];

afterAll(async () => {
  await Promise.all(repositories.map(async (repository) => repository.dispose()));
});
