import * as core from '@actions/core';

import type { ExecResult } from '../../shared/exec';

const ALLOWED_ANNOTATION_COMMANDS = new Set(['error', 'notice', 'warning']);
const ANNOTATION_PROPERTIES_PATTERN =
  /^[A-Za-z]+=(?:[^,:\r\n]|:(?!:))*(?:,[A-Za-z]+=(?:[^,:\r\n]|:(?!:))*)*$/u;

interface ParsedAnnotation {
  command: string;
  data: string;
  properties: string;
}

export function pushValue(args: string[], flag: string, value: string): void {
  if (value !== '') {
    args.push(flag, value);
  }
}

/**
 * Forward CLI stderr lines to stdout via `core.info`.
 *
 * The GitHub Actions runner parses workflow commands from stdout, matching
 * `@actions/core`. Only `::error`, `::warning`, and `::notice` commands at
 * column 0 are passed through as annotations (with any nested commands in their
 * payload neutralized). Every other line is neutralized so untrusted stderr
 * content cannot execute v2 (`::`, after trimming leading whitespace) or v1
 * (`##[`, anywhere in a line) workflow commands.
 *
 * Set `omitErrorCommands` when the caller emits its own `core.error` or fails
 * the step so the runner shows a single consolidated error annotation instead
 * of a duplicate or nested `::error::` command.
 */
export function forwardStderr(stderr: string, options: { omitErrorCommands?: boolean } = {}): void {
  const omitErrorCommands = options.omitErrorCommands ?? false;

  for (const line of splitStderrLines(stderr)) {
    const annotation = parseAllowedAnnotation(line);

    if (annotation !== undefined) {
      if (!omitErrorCommands || annotation.command !== 'error') {
        core.info(formatAnnotation(annotation));
      }
    } else {
      core.info(neutralizeCommandLine(line));
    }
  }
}

/**
 * Neutralize v2 (`::` after optional leading whitespace) and v1 (`##[` anywhere
 * in a line) workflow command markers across every line break the runner splits
 * on (`\r\n`, `\r`, `\n`).
 */
export function neutralizeWorkflowCommands(text: string): string {
  return text
    .split(/(\r\n|\r|\n)/u)
    .map((segment, index) => (index % 2 === 1 ? segment : neutralizeCommandLine(segment)))
    .join('');
}

export function failureDetail(result: ExecResult): string {
  const commandMessage = extractErrorCommandMessage(result.stderr);

  if (commandMessage !== undefined) {
    return neutralizeWorkflowCommands(commandMessage);
  }

  const stderr = splitStderrLines(result.stderr)
    .filter((line) => parseAllowedAnnotation(line) === undefined)
    .join('\n')
    .trim();

  if (stderr !== '') {
    return neutralizeWorkflowCommands(stderr);
  }

  const stdout = result.stdout.trim();

  return stdout === '' ? `exit code ${result.exitCode}` : neutralizeWorkflowCommands(stdout);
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

  return stderr.replace(/(?:\r\n|\r|\n)+$/u, '').split(/\r\n|\r|\n/u);
}

function parseAllowedAnnotation(line: string): ParsedAnnotation | undefined {
  if (!line.startsWith('::')) {
    return undefined;
  }

  const separator = line.indexOf('::', 2);

  if (separator === -1) {
    return undefined;
  }

  const header = line.slice(2, separator);
  const spaceIndex = header.indexOf(' ');
  const command = spaceIndex === -1 ? header : header.slice(0, spaceIndex);

  if (!ALLOWED_ANNOTATION_COMMANDS.has(command)) {
    return undefined;
  }

  const properties = spaceIndex === -1 ? '' : header.slice(spaceIndex + 1);

  if (
    properties !== '' &&
    (!ANNOTATION_PROPERTIES_PATTERN.test(properties) || properties.includes('##['))
  ) {
    return undefined;
  }

  return {
    command,
    data: line.slice(separator + 2),
    properties,
  };
}

function formatAnnotation(annotation: ParsedAnnotation): string {
  const safeData = escapeWorkflowCommandData(
    neutralizeWorkflowCommands(unescapeWorkflowCommandData(annotation.data)),
  );
  const header =
    annotation.properties === ''
      ? annotation.command
      : `${annotation.command} ${annotation.properties}`;

  return `::${header}::${safeData}`;
}

function neutralizeCommandLine(line: string): string {
  // .NET `char.IsWhiteSpace` (used by actions/runner `TrimStart()`) includes
  // U+0085 (NEL), which JavaScript's `\s` omits.
  return line.replace(/^([\s\u0085]*)::/u, '$1: :').replace(/##\[/gu, '# #[');
}

function extractErrorCommandMessage(stderr: string): string | undefined {
  const messages: string[] = [];

  for (const line of splitStderrLines(stderr)) {
    const annotation = parseAllowedAnnotation(line);

    if (annotation?.command === 'error') {
      const unescaped = unescapeWorkflowCommandData(annotation.data).trim();

      if (unescaped !== '') {
        messages.push(unescaped);
      }
    }
  }

  return messages.length > 0 ? messages.join('\n') : undefined;
}

function escapeWorkflowCommandData(value: string): string {
  return value.replace(/%/gu, '%25').replace(/\r/gu, '%0D').replace(/\n/gu, '%0A');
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
