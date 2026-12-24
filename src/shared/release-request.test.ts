import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { exec, execRequired } from './exec';
import {
  openReleaseRequest,
  releaseRequestCommands,
  type ReleaseRequestOptions,
  type RunCli,
} from './release-request';

vi.mock('@actions/core');
vi.mock('./exec', () => ({ exec: vi.fn(), execRequired: vi.fn() }));

const MISSING = new Error('`Step` requires a previous `PrepareRelease` step');

let cwd: string;
let head: string;

function options(overrides: Partial<ReleaseRequestOptions> = {}): ReleaseRequestOptions {
  return { cohort: undefined, cwd, format: 'text', from: '', refresh: false, ...overrides };
}

function saveArtifact(artifact: unknown, name = 'prepared-release-cache.json'): void {
  mkdirSync(join(cwd, '.monochange/local'), { recursive: true });
  writeFileSync(join(cwd, '.monochange/local', name), JSON.stringify(artifact));
}

type Handler = () => string;

/** A CLI whose steps answer in order, and that prepares nothing by default. */
function fakeCli(handlers: Record<string, Handler[]> = {}): Mock<RunCli> {
  return vi.fn<RunCli>(async (args: string[]) => {
    const step = args.includes('--dry-run') ? 'preview' : String(args[1]);
    const handler = handlers[step]?.shift();

    if (handler) {
      return handler();
    }

    if (step === 'preview') {
      throw MISSING;
    }

    return step;
  });
}

function fail(error: unknown): Handler {
  return () => {
    throw error;
  };
}

function calls(run: Mock<RunCli>): string[] {
  return run.mock.calls.map(([args]) => args.slice(1).join(' '));
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'release-request-'));
  head = 'checkout';
  vi.mocked(execRequired).mockResolvedValue('');
  vi.mocked(exec).mockImplementation(async (_command, args) => {
    const ref = String(args.at(-1)).replace('^{commit}', '');

    return ref === 'unknown'
      ? { exitCode: 1, stderr: '', stdout: '' }
      : { exitCode: 0, stderr: '', stdout: `${ref === 'HEAD' ? head : `sha-of-${ref}`}\n` };
  });
});

afterEach(() => {
  vi.clearAllMocks();
  rmSync(cwd, { force: true, recursive: true });
});

describe('releaseRequestCommands', () => {
  it('lists the commands in order, and only one for a banner', () => {
    const request = options({ cohort: 'web', from: 'main', pullRequestNumber: 7, refresh: true });
    const scope = '--refresh --pull-request 7 --from main --cohort web';

    expect(releaseRequestCommands(request).map((args) => args.join(' '))).toEqual([
      `step prepare-release --format json ${scope}`,
      `step commit-release --format json ${scope}`,
      `step open-release-request --format text ${scope}`,
    ]);
    expect(releaseRequestCommands(options({ bannerOnly: true }))).toEqual([
      ['step', 'open-release-request', '--format', 'text', '--banner-only'],
    ]);
  });
});

describe('openReleaseRequest', () => {
  it('prepares, commits, and opens from the resolved commit', async () => {
    const run = fakeCli();

    expect(await openReleaseRequest(options({ from: 'HEAD~1' }), run)).toBe('open-release-request');
    expect(calls(run)).toEqual([
      'open-release-request --format json --from sha-of-HEAD~1 --dry-run',
      'prepare-release --format json --from sha-of-HEAD~1',
      'commit-release --format json --from sha-of-HEAD~1',
      'open-release-request --format text --from sha-of-HEAD~1',
    ]);
  });

  it('leaves an unknown ref to the CLI', async () => {
    const run = fakeCli();

    await openReleaseRequest(options({ from: 'unknown', refresh: true }), run);

    expect(calls(run)[0]).toBe('prepare-release --format json --refresh --from unknown');
  });

  it('only opens for a banner', async () => {
    const run = fakeCli();

    await openReleaseRequest(options({ bannerOnly: true }), run);

    expect(calls(run)).toEqual(['open-release-request --format text --banner-only']);
  });

  it('only opens when a frozen cut is open', async () => {
    const run = fakeCli({ preview: [() => '{"active_cut_pr":{"number":1}}'] });

    await openReleaseRequest(options(), run);

    expect(calls(run)).toHaveLength(2);
    expect(calls(run)[1]).toBe('open-release-request --format text');
  });

  it('reports why the preview failed', async () => {
    const run = fakeCli({ preview: [fail(new Error('pass --cohort <id>'))] });

    await expect(openReleaseRequest(options(), run)).rejects.toThrow('pass --cohort <id>');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['default', undefined, 'prepared-release-cache.json'],
    ['named', 'web', 'prepared-release-cache.web.json'],
  ])('reuses the prepared release of the %s cohort', async (_label, cohort, file) => {
    saveArtifact({ prepared_release: { dry_run: false } }, file);
    const run = fakeCli({ preview: [() => '{"manifest":{}}'] });

    await openReleaseRequest(options({ cohort }), run);

    expect(run.mock.calls.map(([args]) => args[1])).toEqual([
      'open-release-request',
      'commit-release',
      'open-release-request',
    ]);
  });

  it.each([{ prepared_release: { dry_run: true } }, { prepared_release: null }, []])(
    'prepares when the saved release is %j',
    async (artifact) => {
      saveArtifact(artifact);
      const run = fakeCli();

      await openReleaseRequest(options(), run);

      expect(run.mock.calls.map(([args]) => args[1])).toContain('prepare-release');
    },
  );

  it('reports that there is nothing to release', async () => {
    const run = fakeCli({
      'prepare-release': [fail(new Error('no releaseable packages were found for cohort `web`'))],
    });

    expect(await openReleaseRequest(options(), run)).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('passes on other errors from `prepare-release`', async () => {
    const run = fakeCli({ 'prepare-release': [fail('invalid configuration')] });

    await expect(openReleaseRequest(options(), run)).rejects.toBe('invalid configuration');
  });

  it.each([
    ['another error', 'base', new Error('hook failed')],
    ['a release that no longer matches the same commit', 'checkout', MISSING],
  ])('does not prepare again after %s', async (_label, movedTo, error) => {
    const run = fakeCli({
      'commit-release': [fail(error)],
      'prepare-release': [() => (head = movedTo)],
    });

    await expect(openReleaseRequest(options(), run)).rejects.toBe(error);
    expect(execRequired).not.toHaveBeenCalled();
  });

  it.each([
    ['a cut', undefined, { cut_base_commit: 'base', prepared_release: {} }],
    ['a numbered cut', 7, undefined],
  ])('prepares %s again with the configuration of its base', async (_label, number, artifact) => {
    const run = fakeCli({
      'commit-release': [fail(MISSING)],
      'prepare-release': [() => (head = 'base')],
    });

    if (artifact) {
      vi.mocked(execRequired).mockImplementation(async () => {
        saveArtifact(artifact);

        return '';
      });
    }

    await openReleaseRequest(options({ pullRequestNumber: number, refresh: true }), run);

    const scope = `--refresh${number ? ` --pull-request ${number}` : ''}`;
    expect(vi.mocked(execRequired).mock.calls.map(([, args]) => args)).toEqual([
      ['reset', '--hard', 'base'],
      ['clean', '-fd'],
    ]);
    expect(calls(run).slice(-3)).toEqual([
      `prepare-release --format json ${scope} --from base`,
      `commit-release --format json ${scope} --from base`,
      `open-release-request --format text ${scope}`,
    ]);
  });

  it('refuses a base whose configuration does not use cuts', async () => {
    const run = fakeCli({
      'commit-release': [fail(MISSING)],
      'prepare-release': [() => (head = 'base')],
    });

    await expect(openReleaseRequest(options(), run)).rejects.toThrow(
      'Cannot cut a release from base',
    );
    expect(calls(run).at(-1)).toBe('prepare-release --format json --from base');
  });
});
