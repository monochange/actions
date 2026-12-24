import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  BOT,
  CUT,
  CUT_FROM_HEAD,
  changeset,
  config,
  release,
  releaseCommit,
  scratch,
  refreshComment,
} from './scenarios';

describe.concurrent('release-pr with the real CLI', { timeout: 60_000 }, () => {
  it('opens a rolling release request on a fresh runner and updates it later', async () => {
    const repository = await scratch(config(''));

    await release(repository);

    expect(repository.steps()).toEqual([
      'prepare-release',
      'commit-release',
      'open-release-request',
    ]);
    expect(repository.pulls).toMatchObject([
      { base: 'main', head: 'monochange/release/release', number: 1, state: 'open' },
    ]);
    expect(await releaseCommit(repository, 'monochange/release/release')).toEqual({
      identities: [BOT, BOT],
      record: 'true',
    });

    const first = await repository.tip('monochange/release/release');
    await repository.commitToMain(changeset('web'), 'change web');
    await release(repository);

    expect(repository.pulls).toHaveLength(1);
    expect(await repository.tip('monochange/release/release')).not.toBe(first);
    expect(repository.pulls[0]?.body).toContain('web');
  });

  it('cuts from the latest green commit on a fresh runner', async () => {
    const repository = await scratch(config(CUT));
    const green = await repository.tip('main');
    repository.greenCommits = [green];
    await repository.commitToMain({ 'pending.txt': 'checks are running\n' }, 'pending');

    await release(repository);

    expect(repository.pulls).toMatchObject([
      { base: 'release/app-v1.1.0', head: 'monochange/release/app-v1.1.0' },
    ]);
    expect(await repository.tip('release/app-v1.1.0')).toBe(green);
    expect(await releaseCommit(repository, 'monochange/release/app-v1.1.0')).toEqual({
      identities: [BOT, BOT],
      record: 'true',
    });
  });

  it.each([
    { base: 'main', head: 'monochange/release/release', pullRequests: '' },
    { base: 'release/app-v1.1.0', head: 'monochange/release/app-v1.1.0', pullRequests: CUT },
  ])(
    'reports the branches of the pull request into $base',
    async ({ base, head, pullRequests }) => {
      const repository = await scratch(config(pullRequests));

      const result = await repository.action('release-pr', await repository.checkout());

      expect(repository.pulls).toMatchObject([{ base, head }]);
      expect(result.outputs).toMatchObject({
        'base-branch': base,
        'head-branch': head,
        result: 'success',
      });
    },
  );

  it.for([
    { inputs: {}, pullRequests: '', state: 'rolling release' },
    { inputs: {}, pullRequests: CUT, state: 'new cut' },
    { inputs: { refresh: 'true' }, pullRequests: CUT, state: 'refreshed cut' },
  ])(
    'reports the number and URL of a $state if the CLI prints them',
    async ({ inputs, pullRequests }, { skip }) => {
      const repository = await scratch(config(pullRequests));

      if ('refresh' in inputs) {
        await release(repository);
      }

      const result = await repository.action('release-pr', await repository.checkout(), { inputs });
      const { release_request: request } = JSON.parse(String(result.outputs.json)) as {
        release_request: Record<string, unknown>;
      };
      skip(!('number' in request), 'needs a CLI newer than 0.27.0');

      expect(result.outputs).toMatchObject({
        'release-request-number': '1',
        'release-request-url': 'https://github.com/acme/widgets/pull/1',
      });
    },
  );

  it('reports the pull request of a cut that is already open', async () => {
    const repository = await scratch(config(CUT));
    await release(repository);

    const result = await repository.action('release-pr', await repository.checkout());

    expect(result.outputs).toMatchObject({
      'base-branch': 'release/app-v1.1.0',
      'head-branch': 'monochange/release/app-v1.1.0',
      'release-request-number': '1',
      'release-request-url': 'https://github.com/acme/widgets/pull/1',
      result: 'success',
    });
  });

  it.each([
    ['latest_green', CUT],
    ['head', CUT_FROM_HEAD],
  ])('only updates the banner of an open cut from %s', async (_source, pullRequests) => {
    const repository = await scratch(config(pullRequests));
    await release(repository);
    const { main: _main, ...cut } = await repository.branches();
    const main = await repository.commitToMain(changeset('web'), 'change web');
    repository.steps();

    const checkout = await release(repository);

    expect(repository.steps()).toEqual(['open-release-request']);
    expect(await repository.branches()).toEqual({ ...cut, main });
    expect(repository.pulls).toHaveLength(1);
    expect(repository.pulls[0]?.body).toContain('**1 newer commit** (1 changeset)');
    expect(await repository.git(checkout, 'status', '--porcelain')).toBe('');
    expect(await repository.git(checkout, 'rev-parse', 'HEAD')).toBe(main);
  });

  it('cuts an open cut again with `refresh`', async () => {
    const repository = await scratch(config(CUT));
    await release(repository);
    const main = await repository.commitToMain(changeset('app', 'major'), 'break app');

    await release(repository, { inputs: { refresh: 'true' } });

    expect(repository.pulls).toMatchObject([
      { number: 1, state: 'closed' },
      { base: 'release/app-v2.0.0', number: 2, state: 'open' },
    ]);
    expect(await repository.tip('release/app-v2.0.0')).toBe(main);
  });

  it('cuts again for an authorized comment', async () => {
    const repository = await scratch(config(CUT));
    await release(repository);
    const main = await repository.commitToMain(changeset('app', 'patch'), 'fix app');

    await release(repository, { env: refreshComment(repository, 1) });

    expect(await repository.tip('release/app-v1.1.0')).toBe(main);
    expect(repository.pulls).toHaveLength(1);
    expect(await releaseCommit(repository, 'monochange/release/app-v1.1.0')).toHaveProperty(
      'record',
      'true',
    );
  });

  it('cuts from a ref that is relative to the checkout', async () => {
    const repository = await scratch(config(CUT));
    const main = await repository.tip('main');
    await repository.commitToMain(changeset('web'), 'change web');

    await release(repository, { inputs: { from: 'HEAD~1' } });

    expect(await repository.tip('release/app-v1.1.0')).toBe(main);
  });

  it('cuts from a commit with another configuration', async () => {
    const repository = await scratch(config(CUT));
    const green = await repository.tip('main');
    repository.greenCommits = [green];
    await repository.commitToMain(config(`${CUT}\nlabels = ["later"]`), 'change labels');

    await release(repository);

    expect(await repository.tip('release/app-v1.1.0')).toBe(green);
    expect(await releaseCommit(repository, 'monochange/release/app-v1.1.0')).toHaveProperty(
      'record',
      'true',
    );
  });

  it('refuses to cut from a commit that predates cuts', async () => {
    const repository = await scratch(config(''));
    const branches = await repository.branches();
    repository.greenCommits = [String(branches.main)];
    const main = await repository.commitToMain(config(CUT), 'use cuts');

    const result = await repository.action('release-pr', await repository.checkout());

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('does not use `strategy = "cut"`');
    expect(await repository.branches()).toEqual({ main });
    expect(repository.pulls).toEqual([]);
  });

  it.each([
    ['prepared', ['prepare-release'], ['commit-release', 'open-release-request']],
    [
      'committed',
      ['prepare-release', 'commit-release'],
      ['commit-release', 'open-release-request'],
    ],
  ])(
    'reuses a release that an earlier step %s, with its git identity',
    async (_state, earlier, expected) => {
      const repository = await scratch(config(CUT_FROM_HEAD));
      const checkout = await repository.checkout();
      await repository.git(checkout, 'config', 'user.name', 'Release Manager');
      await repository.git(checkout, 'config', 'user.email', 'release@example.invalid');

      for (const step of earlier) {
        expect(await repository.monochange(checkout, 'step', step)).toHaveProperty('status', 0);
      }

      repository.steps();
      const result = await repository.action('release-pr', checkout);

      expect(result.status, result.stdout).toBe(0);
      expect(repository.steps()).toEqual(expected);
      expect(repository.pulls).toHaveLength(1);
      expect(await releaseCommit(repository, 'monochange/release/app-v1.1.0')).toEqual({
        identities: Array(2).fill('Release Manager <release@example.invalid>'),
        record: 'true',
      });
    },
  );

  it('fails instead of preparing again when an earlier release no longer matches', async () => {
    const repository = await scratch(config(''));
    const checkout = await repository.checkout();
    await repository.monochange(checkout, 'step', 'prepare-release');
    writeFileSync(join(checkout, 'later.txt'), 'changed after the release was prepared\n');

    const result = await repository.action('release-pr', checkout);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('`CommitRelease` requires a previous `PrepareRelease` step');
    expect(repository.pulls).toEqual([]);
  });

  it('prepares the release after an earlier preview', async () => {
    const repository = await scratch(config(''));
    const checkout = await repository.checkout();
    await repository.monochange(checkout, 'step', 'prepare-release', '--dry-run');

    const result = await repository.action('release-pr', checkout);

    expect(result.status, result.stdout).toBe(0);
    expect(repository.pulls).toHaveLength(1);
  });

  it.each([
    ['no changesets', {}],
    ['only changesets without a bump', changeset('app', 'none')],
  ])('skips with %s', async (_case, changesets) => {
    const repository = await scratch(config(CUT), changesets);
    const branches = await repository.branches();

    const result = await repository.action('release-pr', await repository.checkout());

    expect(result.status, result.stdout).toBe(0);
    expect(result.outputs.result).toBe('skipped');
    expect(await repository.branches()).toEqual(branches);
    expect(repository.pulls).toEqual([]);
  });

  it('never prepares for `banner-only` or `dry-run`', async () => {
    const repository = await scratch(config(CUT));
    const branches = await repository.branches();
    const checkout = await repository.checkout();

    await release(repository, { inputs: { 'banner-only': 'true' } });
    expect(repository.steps()).toEqual(['open-release-request']);

    const result = await repository.action('release-pr', checkout, {
      inputs: { 'dry-run': 'true' },
    });
    expect(result.outputs.result).toBe('dry-run');
    expect(repository.steps()).toEqual([]);
    expect(await repository.branches()).toEqual(branches);
    expect(repository.pulls).toEqual([]);
  });

  it('commits and opens through the hosted backend', async () => {
    const repository = await scratch(config(''));
    const branches = await repository.branches();

    await release(repository, {
      env: {
        MONOCHANGE_HOSTED_URL: repository.apiUrl,
        MONOCHANGE_RELEASE_BACKEND: 'hosted',
        MONOCHANGE_TOKEN: 'hosted-token',
      },
    });

    // One request for the commit and one for the pull request.
    expect(repository.hosted).toHaveLength(2);
    expect(await repository.branches()).toEqual(branches);
  });
});
