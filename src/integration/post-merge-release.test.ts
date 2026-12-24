import { describe, expect, it } from 'vitest';

import { BOT, CUT, changeset, config, releaseCommit, releaseWithCli, scratch } from './scenarios';

describe.concurrent(
  'post-merge-release open-next-cut with the real CLI',
  { timeout: 60_000 },
  () => {
    it('commits the next cut with its release record', async () => {
      const repository = await scratch(config(CUT));
      await releaseWithCli(repository);
      const { base } = await repository.merge(1);
      await repository.commitToMain(changeset('web'), 'change web');

      const result = await repository.action(
        'post-merge-release',
        await repository.checkout(base),
        { inputs: { 'open-next-cut': 'true' } },
      );

      expect(result.status, result.stdout).toBe(0);
      expect(result.outputs.result).toBe('success');
      expect(result.stdout).not.toContain('::warning::');
      expect(repository.pulls[1]).toMatchObject({ base: 'release/web-v1.1.0', state: 'open' });
      expect(await releaseCommit(repository, 'monochange/release/web-v1.1.0')).toEqual({
        identities: [BOT, BOT],
        record: 'true',
      });
    });

    it('succeeds when nothing is left to release', async () => {
      const repository = await scratch(config(CUT));
      await releaseWithCli(repository);
      const { base } = await repository.merge(1);

      const result = await repository.action(
        'post-merge-release',
        await repository.checkout(base),
        { inputs: { 'open-next-cut': 'true' } },
      );

      expect(result.status, result.stdout).toBe(0);
      expect(result.stdout).toContain('Nothing to release');
      expect(result.stdout).not.toContain('::warning::');
      expect(repository.pulls).toHaveLength(1);
    });
  },
);
