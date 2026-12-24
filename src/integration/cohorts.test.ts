import { describe, expect, it } from 'vitest';

import {
  CUT,
  changeset,
  config,
  release,
  releaseCommit,
  releaseWithCli,
  scratch,
  refreshComment,
} from './scenarios';

/** The pinned CLI predates cohorts and the skip for untagged cuts, so these need a newer one. */
describe
  .runIf(process.env.MONOCHANGE_TEST_CLI)
  .concurrent('release cohorts with the real CLI', { timeout: 60_000 }, () => {
    const cohorts = config(
      '',
      `[cohort.backend]
members = ["app"]

[cohort.backend.pull_requests]
strategy = "cut"

[cohort.frontend]
members = ["web"]
`,
    );
    const both = { ...changeset('app'), ...changeset('web') };

    it('releases only the selected cohort', async () => {
      const repository = await scratch(cohorts, both);

      await release(repository, { inputs: { cohort: 'backend' } });
      await release(repository, { inputs: { cohort: 'frontend' } });

      expect(repository.pulls).toMatchObject([
        { base: 'release/backend/app-v1.1.0', number: 1 },
        { base: 'main', head: 'monochange/release/frontend', number: 2 },
      ]);
      expect(
        await releaseCommit(repository, 'monochange/release/backend/app-v1.1.0'),
      ).toHaveProperty('record', 'true');
    });

    it('fails without a cohort and skips a cohort with nothing to release', async () => {
      const repository = await scratch(cohorts);

      const missing = await repository.action('release-pr', await repository.checkout());
      expect(missing.status).toBe(1);
      expect(missing.stdout).toContain('pass --cohort <id>');

      const empty = await repository.action('release-pr', await repository.checkout(), {
        inputs: { cohort: 'frontend' },
      });
      expect(empty.status, empty.stdout).toBe(0);
      expect(empty.outputs.result).toBe('skipped');
      expect(repository.pulls).toEqual([]);
    });

    it.each([
      { args: [], configuration: config(CUT), inputs: {}, name: 'release-pr' },
      {
        args: ['--cohort', 'backend'],
        configuration: cohorts,
        inputs: { cohort: 'backend' },
        name: 'release-pr',
      },
      {
        args: ['--cohort', 'backend'],
        configuration: cohorts,
        inputs: { cohort: 'backend', format: 'text' },
        name: 'release-pr',
      },
      { args: [], configuration: config(CUT), inputs: {}, name: 'open-release-request' },
      {
        args: [],
        configuration: config(CUT),
        inputs: { 'hosted-url': 'https://127.0.0.1' },
        name: 'hosted-release',
      },
    ])(
      'skips $name with $inputs while a merged cut has no tag',
      async ({ args, configuration, inputs, name }) => {
        const repository = await scratch(configuration);
        await releaseWithCli(repository, ...args);
        await repository.merge(1);
        const branches = await repository.branches();

        const result = await repository.action(name, await repository.checkout(), {
          env: { ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'token', ACTIONS_ID_TOKEN_REQUEST_URL: 'url' },
          inputs,
        });

        expect(result.status, result.stdout).toBe(0);
        expect(result.outputs.result).toBe('skipped');
        expect(result.outputs['head-branch'] ?? '').toBe('');
        expect(result.stdout).toContain('::warning::No release request was opened');
        expect(await repository.branches()).toEqual(branches);
        expect(repository.pulls).toHaveLength(1);
      },
    );

    it('reports the cohort of a refreshed pull request', async () => {
      const repository = await scratch(cohorts, both);
      await release(repository, { inputs: { cohort: 'backend' } });

      const result = await repository.action('release-pr', await repository.checkout(), {
        env: refreshComment(repository, 1),
      });

      expect(result.outputs).toMatchObject({
        'base-branch': 'release/backend/app-v1.1.0',
        cohort: 'backend',
        'head-branch': 'monochange/release/backend/app-v1.1.0',
      });
    });

    it('warns when another merged cut stops the next one', async () => {
      const repository = await scratch(config(CUT));
      await releaseWithCli(repository);
      const { base } = await repository.merge(1);
      const tag = await repository.monochange(
        await repository.checkout(base),
        'step',
        'tag-release',
        '--from',
        'HEAD',
      );
      expect(tag.status, tag.stderr).toBe(0);
      await repository.commitToMain(changeset('web'), 'change web');
      await releaseWithCli(repository);
      const second = await repository.merge(2);
      await repository.git(repository.remote, 'tag', '--delete', 'app/v1.1.0');

      const result = await repository.action(
        'post-merge-release',
        await repository.checkout(second.base),
        { inputs: { 'open-next-cut': 'true' } },
      );

      expect(result.status, result.stdout).toBe(0);
      expect(result.outputs.result).toBe('success');
      expect(result.stdout).toContain('::warning::No release request was opened');
      expect(repository.pulls).toHaveLength(2);
    });

    it('refreshes only the pull request of an authorized comment', async () => {
      const repository = await scratch(cohorts, both);
      await release(repository, { inputs: { cohort: 'backend' } });
      await release(repository, { inputs: { cohort: 'frontend' } });
      const before = await repository.branches();
      const main = await repository.commitToMain(changeset('app', 'patch'), 'fix app');
      await release(repository, { env: refreshComment(repository, 1) });

      const after = await repository.branches();
      expect(after['release/backend/app-v1.1.0']).toBe(main);
      expect(after['monochange/release/frontend']).toBe(before['monochange/release/frontend']);
      expect(repository.pulls).toHaveLength(2);
      expect(
        await releaseCommit(repository, 'monochange/release/backend/app-v1.1.0'),
      ).toHaveProperty('record', 'true');
    });

    it.each([
      { cohort: 'backend', configuration: cohorts },
      { cohort: 'default', configuration: config(CUT, '[cohort.frontend]\nmembers = ["web"]\n') },
    ])('opens the next cut of the $cohort cohort', async ({ cohort, configuration }) => {
      const repository = await scratch(configuration, both);
      await releaseWithCli(repository, '--cohort', cohort);
      const { base } = await repository.merge(1);
      await repository.commitToMain(
        { '.changeset/next.md': '---\napp: minor\n---\n\n# Next\n' },
        'next change',
      );

      const result = await repository.action(
        'post-merge-release',
        await repository.checkout(base),
        { inputs: { 'open-next-cut': 'true' } },
      );

      expect(result.status, result.stdout).toBe(0);
      expect(result.outputs.cohort).toBe(cohort);
      expect(result.stdout).not.toContain('::warning::');
      expect(repository.pulls[1]).toMatchObject({
        base: `release/${cohort}/app-v1.2.0`,
        state: 'open',
      });
    });
  });
