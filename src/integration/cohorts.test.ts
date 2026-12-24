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

/** The pinned CLI predates cohorts, so these need a newer one. */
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
