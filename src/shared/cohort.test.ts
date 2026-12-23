import { describe, expect, it } from 'vitest';

import { DEFAULT_COHORT, isValidNamedCohortId, parseCohortFilter } from './cohort';

describe('cohort helpers', () => {
  it('validates lowercase named cohort ids and rejects reserved or malformed values', () => {
    expect(isValidNamedCohortId('sdk')).toBe(true);
    expect(isValidNamedCohortId('web-2_api')).toBe(true);
    expect(isValidNamedCohortId('a')).toBe(true);
    expect(isValidNamedCohortId('0')).toBe(true);

    for (const invalid of [
      '',
      ' ',
      ' sdk ',
      'SDK',
      'sdk--api',
      'sdk-',
      '-sdk',
      'sdk/api',
      'sdk api',
      'default',
      'all',
      'release',
      null,
      undefined,
      42,
    ]) {
      expect(isValidNamedCohortId(invalid)).toBe(false);
    }
  });

  it('parses optional cohort filters allowing empty, default, and named cohorts', () => {
    expect(parseCohortFilter('')).toBeUndefined();
    expect(parseCohortFilter(DEFAULT_COHORT)).toBe('default');
    expect(parseCohortFilter('sdk')).toBe('sdk');
    expect(parseCohortFilter('web-2_api')).toBe('web-2_api');

    for (const invalid of ['Web', ' web ', ' ', 'web--api', '-web', 'web-', 'all', 'release']) {
      expect(() => parseCohortFilter(invalid)).toThrow('Malformed `cohort` input');
    }
  });
});
