import { describe, expect, it } from 'vitest';

import { config, scratch } from './scenarios';

describe.concurrent('missing release records with the pinned CLI', { timeout: 60_000 }, () => {
  it.each(['publish-packages', 'post-merge-release'])(
    'skips %s before publication',
    async (name) => {
      const repository = await scratch(config(''));
      const result = await repository.action(name, await repository.checkout(), {
        inputs: { 'publish-packages': 'true', ref: 'origin/main' },
      });

      expect(result.status, result.stdout).toBe(0);
      expect(result.outputs).toMatchObject(
        name === 'publish-packages'
          ? { result: 'skipped', 'has-release-record': 'false', json: 'null' }
          : {
              result: 'skipped',
              tagged: 'false',
              'release-published': 'false',
              'packages-published': 'false',
              published: 'false',
              cohort: '',
              tags: '{}',
            },
      );
      expect(repository.steps()).toEqual(['release-record']);
    },
  );

  it('fails when publish-packages requires a record', async () => {
    const repository = await scratch(config(''));
    const result = await repository.action('publish-packages', await repository.checkout(), {
      inputs: { 'fail-if-missing': 'true' },
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('no monochange release record found');
    expect(repository.steps()).toEqual(['release-record']);
  });
});
