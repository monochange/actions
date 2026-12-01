import * as core from '@actions/core';

import type { ExecResult } from '../../shared/exec';

const ERROR_COMMAND_PATTERN = /^::error(?: .*?)?::(.*)$/u;
const WORKFLOW_COMMAND_PATTERN = /^::[a-z-]+(?: .*?)?::/u;

export function pushValue(args: string[], flag: string, value: string): void {
  if (value !== '') {
    args.push(flag, value);
  }
}

/**
 * Forward CLI stderr lines to stdout via `core.info`.
 *
 * The GitHub Actions runner parses workflow commands (`::error`, `::warning`,
 * etc.) from stdout, matching `@actions/core`. Writing each line through
 * `core.info` lets annotations take effect while keeping plain diagnostic lines
 * visible in step logs.
 *
 * Set `omitErrorCommands` when the caller emits its own `core.error` or fails
 * the step so the runner shows a single consolidated error annotation instead
 * of a duplicate or nested `::error::` command.
 */
export function forwardStderr(stderr: string, options: { omitErrorCommands?: boolean } = {}): void {
  const omitErrorCommands = options.omitErrorCommands ?? false;

  for (const line of splitStderrLines(stderr)) {
    if (!omitErrorCommands || !ERROR_COMMAND_PATTERN.test(line)) {
      core.info(line);
    }
  }
}

export function failureDetail(result: ExecResult): string {
  const commandMessage = extractErrorCommandMessage(result.stderr);

  if (commandMessage !== undefined) {
    return commandMessage;
  }

  const stderr = splitStderrLines(result.stderr)
    .filter((line) => !WORKFLOW_COMMAND_PATTERN.test(line))
    .join('\n')
    .trim();

  if (stderr !== '') {
    return stderr;
  }

  const stdout = result.stdout.trim();

  return stdout === '' ? `exit code ${result.exitCode}` : stdout;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function splitStderrLines(stderr: string): string[] {
  if (stderr.trim() === '') {
    return [];
  }

  return stderr.replace(/(?:\r?\n)+$/u, '').split(/\r?\n/u);
}

function extractErrorCommandMessage(stderr: string): string | undefined {
  const messages: string[] = [];

  for (const line of splitStderrLines(stderr)) {
    const match = ERROR_COMMAND_PATTERN.exec(line);

    if (match?.[1] !== undefined) {
      const unescaped = unescapeWorkflowCommandData(match[1]).trim();

      if (unescaped !== '') {
        messages.push(unescaped);
      }
    }
  }

  return messages.length > 0 ? messages.join('\n') : undefined;
}

function unescapeWorkflowCommandData(value: string): string {
  return value.replace(/%(?:0[Aa]|0[Dd]|25)/gu, (token) => {
    switch (token.toUpperCase()) {
      case '%0A': {
        return '\n';
      }
      case '%0D': {
        return '\r';
      }
      default: {
        return '%';
      }
    }
  });
}
