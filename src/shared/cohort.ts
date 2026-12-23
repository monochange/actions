export const DEFAULT_COHORT = 'default';
export const COHORT_ID_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export const RESERVED_COHORTS = new Set(['default', 'all', 'release']);

export function isValidNamedCohortId(value: unknown): value is string {
  return typeof value === 'string' && COHORT_ID_PATTERN.test(value) && !RESERVED_COHORTS.has(value);
}

export function parseCohortFilter(cohort: string): string | undefined {
  if (cohort === '') {
    return undefined;
  }

  if (cohort === DEFAULT_COHORT) {
    return cohort;
  }

  if (!isValidNamedCohortId(cohort)) {
    throw new Error('Malformed `cohort` input: expected a lowercase named cohort id or `default`.');
  }

  return cohort;
}
