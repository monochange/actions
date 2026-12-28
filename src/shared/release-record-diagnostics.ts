import { isRecord, safeJsonParse } from './json';

// Contract from the CLI diagnostic map (crates/monochange/src/output/diagnostic.rs):
// release.record_failed also covers malformed or unsupported records, so only
// the exact absent-record summary identifies a missing record.
const MISSING_RECORD_SUMMARY_PREFIX = 'no monochange release record found';

export function cliDiagnostics(stderr: string): Record<string, unknown>[] {
  const diagnostics: Record<string, unknown>[] = [];

  for (const line of stderr.split('\n')) {
    const trimmed = line.trim();

    if (trimmed.startsWith('{')) {
      const parsed = safeJsonParse(trimmed);

      if (isRecord(parsed) && parsed.event === 'diagnostic') {
        diagnostics.push(parsed);
      }
    }
  }

  return diagnostics;
}

export function missingRecordSummary(diagnostics: Record<string, unknown>[]): string | undefined {
  for (const diagnostic of diagnostics) {
    const summary = diagnostic.summary;

    if (
      diagnostic.code === 'release.record_failed' &&
      typeof summary === 'string' &&
      summary.startsWith(MISSING_RECORD_SUMMARY_PREFIX)
    ) {
      return summary;
    }
  }

  return undefined;
}
