import { isRecord } from './json';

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

function readResponseCohort(response: unknown): string | undefined {
  // The CLI names the cohort in the release manifest, and omits the default one.
  const manifest = isRecord(response) ? response.manifest : undefined;
  const raw: unknown = isRecord(manifest) ? manifest.cohort : undefined;

  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }

  if (typeof raw !== 'string' || (raw !== DEFAULT_COHORT && !isValidNamedCohortId(raw))) {
    throw new Error(
      'Malformed `cohort` in monochange step open-release-request response: expected a lowercase named cohort id or `default`.',
    );
  }

  return raw;
}

/**
 * The cohort of a release request: the requested one, or else the one in the
 * response of `open-release-request`. Empty if neither names a cohort.
 */
export function resolveResponseCohort(requested: string | undefined, response: unknown): string {
  const cohort = readResponseCohort(response);

  if (requested !== undefined && cohort !== undefined && cohort !== requested) {
    throw new Error(
      `Conflicting cohort from monochange step open-release-request: response cohort \`${cohort}\` does not match requested cohort \`${requested}\`.`,
    );
  }

  return requested ?? cohort ?? '';
}
