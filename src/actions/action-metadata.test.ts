import { describe, expect, it } from 'vitest';

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { parse } from 'yaml';

const actionsDirectory = 'src/actions';

/** Read every variant from disk so a new directory cannot miss the metadata guard. */
const variantDirectories = readdirSync(actionsDirectory, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .filter((entry) => existsSync(join(actionsDirectory, entry.name, 'index.ts')))
  .map((entry) => entry.name)
  .toSorted();

const metadataFiles = [
  'action.yml',
  ...variantDirectories.map((variant) => join(variant, 'action.yml')),
];

type Described = {
  description?: string;
};

type ActionMetadata = Described & {
  inputs?: Record<string, Described & { default?: string; options?: string[] }>;
  outputs?: Record<string, Described>;
};

const inputReaderCall =
  /\b(?:core\.)?(?:getInput|getOptionalInput|getBooleanInput|getOptionalBooleanInput|input|getBoolean|bool)\s*\(\s*(['"])([a-z0-9-]+)\1/gu;
const requiredInputCall = /(?:core\.)?getInput\(\s*(['"])([a-z0-9-]+)\1\s*,\s*\{([^}]*)\}/gu;

/** Resolve a relative TypeScript import from a source file. */
function resolveRelativeImport(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier);

  for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }

  return undefined;
}

/** Collect a variant's implementation and every local module it imports. */
function variantSourceFiles(variant: string): string[] {
  const pending = [join(actionsDirectory, variant, 'index.ts')];
  const files = new Set<string>();

  while (pending.length > 0) {
    const file = pending.pop();

    if (file !== undefined && !files.has(file)) {
      files.add(file);

      const source = readFileSync(file, 'utf8');

      for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/gu)) {
        const specifier = match[1];

        if (specifier?.startsWith('.')) {
          const imported = resolveRelativeImport(file, specifier);

          if (imported !== undefined && !files.has(imported)) {
            pending.push(imported);
          }
        }
      }
    }
  }

  return [...files];
}

/** Find every input a variant reads and every input it reads as required. */
function auditVariantInputs(variant: string): {
  declared: Set<string>;
  read: Set<string>;
  required: Set<string>;
} {
  const metadata = parse(readFileSync(join(variant, 'action.yml'), 'utf8')) as ActionMetadata;
  const read = new Set<string>();
  const required = new Set<string>();

  for (const file of variantSourceFiles(variant)) {
    const source = readFileSync(file, 'utf8');

    for (const match of source.matchAll(inputReaderCall)) {
      const name = match[2];

      if (name !== undefined) {
        read.add(name);
      }
    }

    for (const match of source.matchAll(requiredInputCall)) {
      const name = match[2];
      const options = match[3];

      if (name !== undefined && options !== undefined && /required\s*:\s*true/u.test(options)) {
        required.add(name);
      }
    }
  }

  return { declared: new Set(Object.keys(metadata.inputs ?? {})), read, required };
}

/** Collect every action-level, input, and output description with its metadata path. */
function descriptions(metadata: ActionMetadata): [string, string][] {
  const entries: [string, string][] = [];

  if (metadata.description !== undefined) {
    entries.push(['description', metadata.description]);
  }

  for (const field of ['inputs', 'outputs'] as const) {
    for (const [name, entry] of Object.entries(metadata[field] ?? {})) {
      if (entry.description !== undefined) {
        entries.push([`${field}.${name}.description`, entry.description]);
      }
    }
  }

  return entries;
}

describe('action metadata descriptions', () => {
  it.each(metadataFiles)('%s has no GitHub expression in a description', (file) => {
    const metadata = parse(readFileSync(file, 'utf8')) as ActionMetadata;
    const entries = descriptions(metadata);

    expect(entries.length, `${file} declares descriptions`).toBeGreaterThan(0);

    for (const [path, description] of entries) {
      // GitHub evaluates `${{ }}` in action metadata, where only `inputs` and
      // `runs` contexts exist, so a description must stay plain text.
      expect(description, `${file} ${path} must not contain \${{ }}`).not.toContain('${{');
    }
  });

  it.each([
    [
      'open-release-request',
      [
        'base-branch',
        'head-branch',
        'json',
        'release-request-number',
        'release-request-url',
        'result',
      ],
    ],
    ['release-preview', ['json', 'result', 'summary']],
    ['release-record', ['has-release-record', 'json', 'result', 'summary']],
    ['tag-release', ['json', 'result', 'tag', 'tags']],
  ])('%s declares exactly the outputs that it sets', (variant, expected) => {
    const metadata = parse(readFileSync(join(variant, 'action.yml'), 'utf8')) as ActionMetadata;

    expect(Object.keys(metadata.outputs ?? {}).toSorted()).toEqual(expected);
  });

  it('declares release-cut and sync inputs across standalone and root manifests', () => {
    const root = parse(readFileSync('action.yml', 'utf8')) as ActionMetadata;
    const mergeAction = parse(readFileSync('merge/action.yml', 'utf8')) as ActionMetadata;
    const releasePr = parse(readFileSync('release-pr/action.yml', 'utf8')) as ActionMetadata;
    const postMerge = parse(
      readFileSync('post-merge-release/action.yml', 'utf8'),
    ) as ActionMetadata;
    const hostedRelease = parse(
      readFileSync('hosted-release/action.yml', 'utf8'),
    ) as ActionMetadata;
    const syncRelease = parse(readFileSync('sync-release/action.yml', 'utf8')) as ActionMetadata;

    expect(root.inputs?.mode?.default).toBe('');
    expect(root.inputs?.['minimum-reviewer-permission']?.options).toContain('write');

    for (const inputName of [
      'cohort',
      'refresh',
      'banner-only',
      'from',
      'refresh-command',
      'minimum-reviewer-permission',
    ]) {
      expect(
        releasePr.inputs?.[inputName],
        `release-pr/action.yml input ${inputName}`,
      ).toBeDefined();
    }
    expect(releasePr.inputs?.['minimum-reviewer-permission']?.options).toContain('write');
    expect(releasePr.outputs?.cohort).toBeDefined();

    for (const inputName of [
      'sync-release',
      'open-next-cut',
      'base-branch',
      'github-token',
      'cohort',
    ]) {
      expect(
        postMerge.inputs?.[inputName],
        `post-merge-release/action.yml input ${inputName}`,
      ).toBeDefined();
    }
    expect(root.inputs?.cohort).toBeDefined();
    expect(root.inputs?.['merge-method']?.default).toBe('fast-forward');
    expect(root.outputs?.cohort).toBeDefined();
    expect(mergeAction.inputs?.cohort).toBeDefined();
    expect(mergeAction.outputs?.cohort).toBeDefined();
    expect(mergeAction.inputs?.['merge-method']?.default).toBe('fast-forward');
    expect(mergeAction.inputs?.['merge-method']?.options).toEqual(['fast-forward', 'cherry-pick']);
    expect(postMerge.outputs?.cohort).toBeDefined();
    expect(postMerge.outputs?.tags).toBeDefined();

    expect(hostedRelease.outputs?.cohort).toBeDefined();

    for (const inputName of ['cohort', 'refresh', 'from']) {
      expect(
        hostedRelease.inputs?.[inputName],
        `hosted-release/action.yml input ${inputName}`,
      ).toBeDefined();
    }

    for (const inputName of ['name', 'from', 'mode', 'open-request', 'backend', 'hosted-url']) {
      expect(
        syncRelease.inputs?.[inputName],
        `sync-release/action.yml input ${inputName}`,
      ).toBeDefined();
    }
  });

  it.each(variantDirectories)('%s declares every input its implementation reads', (variant) => {
    const audit = auditVariantInputs(variant);

    expect(
      [...audit.read].filter((name) => !audit.declared.has(name)).toSorted(),
      `${variant}/action.yml must declare every input read in src`,
    ).toEqual([]);
  });

  it('declares every required variant input in the root action metadata', () => {
    const root = parse(readFileSync('action.yml', 'utf8')) as ActionMetadata;

    for (const variant of variantDirectories) {
      for (const name of auditVariantInputs(variant).required) {
        expect(
          root.inputs?.[name],
          `action.yml must declare required input \`${name}\` read by ${variant}`,
        ).toBeDefined();
      }
    }
  });
});
