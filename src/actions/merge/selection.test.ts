import { describe, expect, it, vi } from 'vitest';

import type { GitHubClient, GitHubPullSummary } from '../../shared/github';
import {
  extractHeadBranchSuffix,
  listAllOpenPullRequests,
  normalizeHeadBranchPrefix,
  parsePullRequestMetadata,
  selectReleasePullRequestCandidate,
  validatePullRequestCohort,
} from './selection';

function rollingBody(payload: Record<string, unknown>, extra = ''): string {
  return `${extra}<!-- monochange:cohort-meta ${JSON.stringify(payload)} -->`;
}

function cutBody(payload: Record<string, unknown>, extra = ''): string {
  return `${extra}<!-- monochange:cut-meta:start ${JSON.stringify(payload)} monochange:cut-meta:end -->`;
}

function makeCandidate(
  overrides: Partial<GitHubPullSummary> & { number: number; ref: string },
): GitHubPullSummary {
  const { number, ref, ...rest } = overrides;

  return {
    number,
    html_url: `https://github.com/example/project/pull/${number}`,
    state: 'open',
    body: null,
    base: { ref: 'main', repo: { full_name: 'example/project' } },
    head: { ref, repo: { full_name: 'example/project' } },
    ...rest,
  };
}

describe('merge branch prefix normalization', () => {
  it('normalizes trailing slashes and rejects empty prefixes', () => {
    expect(normalizeHeadBranchPrefix('monochange/release/')).toBe('monochange/release');
    expect(normalizeHeadBranchPrefix('monochange/release')).toBe('monochange/release');
    expect(normalizeHeadBranchPrefix('  monochange/release///  ')).toBe('monochange/release');

    expect(() => normalizeHeadBranchPrefix('')).toThrow('head-branch-prefix');
    expect(() => normalizeHeadBranchPrefix('   ')).toThrow('head-branch-prefix');
    expect(() => normalizeHeadBranchPrefix('///')).toThrow('head-branch-prefix');
  });

  it('matches exact prefix path components and rejects siblings or substrings', () => {
    expect(extractHeadBranchSuffix('monochange/release/sdk', 'monochange/release')).toBe('sdk');
    expect(extractHeadBranchSuffix('monochange/release/sdk/cut-1', 'monochange/release')).toBe(
      'sdk/cut-1',
    );
    expect(extractHeadBranchSuffix('monochange/release/', 'monochange/release')).toBeUndefined();
    expect(extractHeadBranchSuffix('monochange/release', 'monochange/release')).toBeUndefined();
    expect(
      extractHeadBranchSuffix('monochange/release-other/sdk', 'monochange/release'),
    ).toBeUndefined();
    expect(
      extractHeadBranchSuffix('feature/monochange/release/sdk', 'monochange/release'),
    ).toBeUndefined();
  });
});

describe('parsePullRequestMetadata', () => {
  it('returns none when no authoritative monochange marker is present', () => {
    expect(parsePullRequestMetadata(undefined)).toEqual({ status: 'none' });
    expect(parsePullRequestMetadata(null)).toEqual({ status: 'none' });
    expect(parsePullRequestMetadata('Release PR for sdk <!-- unrelated comment -->')).toEqual({
      status: 'none',
    });
    expect(
      parsePullRequestMetadata('<!-- monochange:cohort-meta-extra {"cohort":"sdk"} -->'),
    ).toEqual({ status: 'none' });
  });

  it('parses valid rolling markers with extra fingerprint fields and multiline formatting', () => {
    expect(
      parsePullRequestMetadata(
        rollingBody({ cohort: 'sdk', fingerprint: 'sha256:abc123', packages: ['a'] }, 'Intro\n'),
      ),
    ).toEqual({
      status: 'valid',
      metadata: { kind: 'rolling', cohort: 'sdk' },
    });

    expect(
      parsePullRequestMetadata(
        '<!--\n  monochange:cohort-meta\n  {\n    "cohort": "default"\n  }\n-->',
      ),
    ).toEqual({
      status: 'valid',
      metadata: { kind: 'rolling', cohort: 'default' },
    });
  });

  it('parses valid frozen cut markers for named and implicit default cohorts', () => {
    expect(
      parsePullRequestMetadata(
        cutBody({
          cut_id: '2026-12-23-abc',
          head_branch: 'monochange/release/sdk/2026-12-23-abc',
          cut_base_branch: 'main',
          base_branch: 'main',
          cohort: 'sdk',
        }),
      ),
    ).toEqual({
      status: 'valid',
      metadata: {
        kind: 'cut',
        cohort: 'sdk',
        cutId: '2026-12-23-abc',
        headBranch: 'monochange/release/sdk/2026-12-23-abc',
        cutBaseBranch: 'main',
        baseBranch: 'main',
      },
    });

    expect(
      parsePullRequestMetadata(
        cutBody({
          cut_id: 'cut-1',
          head_branch: 'monochange/release/cut-1',
          cut_base_branch: 'release-base',
          base_branch: 'main',
        }),
      ),
    ).toEqual({
      status: 'valid',
      metadata: {
        kind: 'cut',
        cohort: 'default',
        cutId: 'cut-1',
        headBranch: 'monochange/release/cut-1',
        cutBaseBranch: 'release-base',
        baseBranch: 'main',
      },
    });
  });

  it('parses combined cohort-meta and cut-meta markers when owners match', () => {
    const cliNamedCutBody = [
      '<!-- monochange:cohort-meta {"cohort":"sdk"} -->',
      '<!-- monochange:cut-meta:start {"cut_id":"v2.0.0","base_branch":"main","cut_base_branch":"release/sdk/v2.0.0","head_branch":"monochange/release/sdk/v2.0.0","cut_base_commit":"0123456789abcdef0123456789abcdef01234567","targets":["sdk@2.0.0"],"cohort":"sdk"} monochange:cut-meta:end -->',
    ].join('\n');

    expect(parsePullRequestMetadata(cliNamedCutBody)).toEqual({
      status: 'valid',
      metadata: {
        kind: 'cut',
        cohort: 'sdk',
        cutId: 'v2.0.0',
        headBranch: 'monochange/release/sdk/v2.0.0',
        cutBaseBranch: 'release/sdk/v2.0.0',
        baseBranch: 'main',
      },
    });

    const fingerprintedNamedCutBody = [
      rollingBody({
        cohort: 'sdk',
        changesets: ['.changeset/add-sdk.md'],
        writes: ['packages/sdk/package.json'],
      }),
      cutBody({
        cut_id: 'v2.0.0',
        base_branch: 'main',
        cut_base_branch: 'release/sdk/v2.0.0',
        head_branch: 'monochange/release/sdk/v2.0.0',
        cohort: 'sdk',
      }),
    ].join('\n');

    expect(parsePullRequestMetadata(fingerprintedNamedCutBody)).toEqual({
      status: 'valid',
      metadata: {
        kind: 'cut',
        cohort: 'sdk',
        cutId: 'v2.0.0',
        headBranch: 'monochange/release/sdk/v2.0.0',
        cutBaseBranch: 'release/sdk/v2.0.0',
        baseBranch: 'main',
      },
    });

    const combinedDefaultCutBody = [
      rollingBody({ cohort: 'default', changesets: ['a.md'], writes: ['package.json'] }),
      cutBody({
        cut_id: 'v1.0.0',
        base_branch: 'main',
        cut_base_branch: 'release/v1.0.0',
        head_branch: 'monochange/release/v1.0.0',
      }),
    ].join('\n');

    expect(parsePullRequestMetadata(combinedDefaultCutBody)).toEqual({
      status: 'valid',
      metadata: {
        kind: 'cut',
        cohort: 'default',
        cutId: 'v1.0.0',
        headBranch: 'monochange/release/v1.0.0',
        cutBaseBranch: 'release/v1.0.0',
        baseBranch: 'main',
      },
    });
  });

  it.each([
    [
      'conflicting named owners between cohort-meta and cut-meta',
      `${rollingBody({ cohort: 'sdk' })}\n${cutBody({ cut_id: 'v2.0.0', head_branch: 'monochange/release/web/v2.0.0', cut_base_branch: 'release/web/v2.0.0', base_branch: 'main', cohort: 'web' })}`,
      'conflicting cohort owners between cohort-meta (`sdk`) and cut-meta (`web`)',
    ],
    [
      'conflicting named cohort-meta and implicit default cut-meta',
      `${rollingBody({ cohort: 'sdk' })}\n${cutBody({ cut_id: 'v2.0.0', head_branch: 'monochange/release/v2.0.0', cut_base_branch: 'release/v2.0.0', base_branch: 'main' })}`,
      'conflicting cohort owners between cohort-meta (`sdk`) and cut-meta (`default`)',
    ],
    [
      'conflicting default cohort-meta and named cut-meta',
      `${rollingBody({ cohort: 'default' })}\n${cutBody({ cut_id: 'v2.0.0', head_branch: 'monochange/release/sdk/v2.0.0', cut_base_branch: 'release/sdk/v2.0.0', base_branch: 'main', cohort: 'sdk' })}`,
      'conflicting cohort owners between cohort-meta (`default`) and cut-meta (`sdk`)',
    ],
    [
      'rolling marker with stray cut end',
      `${rollingBody({ cohort: 'sdk' })}\nmonochange:cut-meta:end -->`,
      'malformed or unclosed frozen cut metadata marker',
    ],
    [
      'duplicate rolling markers alongside valid cut marker',
      `${rollingBody({ cohort: 'sdk' })}\n${rollingBody({ cohort: 'sdk' })}\n${cutBody({ cut_id: 'v2.0.0', head_branch: 'monochange/release/sdk/v2.0.0', cut_base_branch: 'release/sdk/v2.0.0', base_branch: 'main', cohort: 'sdk' })}`,
      'multiple rolling cohort metadata markers',
    ],
    [
      'valid rolling marker alongside duplicate cut markers',
      `${rollingBody({ cohort: 'sdk' })}\n${cutBody({ cut_id: 'v2.0.0', head_branch: 'monochange/release/sdk/v2.0.0', cut_base_branch: 'release/sdk/v2.0.0', base_branch: 'main', cohort: 'sdk' })}\n${cutBody({ cut_id: 'v2.0.1', head_branch: 'monochange/release/sdk/v2.0.1', cut_base_branch: 'release/sdk/v2.0.1', base_branch: 'main', cohort: 'sdk' })}`,
      'multiple frozen cut metadata markers',
    ],
    [
      'multiple rolling markers',
      `${rollingBody({ cohort: 'sdk' })}\n${rollingBody({ cohort: 'web' })}`,
      'multiple rolling cohort metadata markers',
    ],
    [
      'unclosed rolling marker',
      '<!-- monochange:cohort-meta {"cohort":"sdk"}',
      'malformed or unclosed rolling cohort metadata marker',
    ],
    [
      'empty rolling marker without space',
      '<!-- monochange:cohort-meta-->',
      'malformed or unclosed rolling cohort metadata marker',
    ],
    [
      'invalid JSON in rolling marker',
      '<!-- monochange:cohort-meta {not-json} -->',
      'malformed JSON in rolling cohort metadata marker',
    ],
    [
      'non-object JSON in rolling marker',
      '<!-- monochange:cohort-meta ["sdk"] -->',
      'rolling cohort metadata marker must contain a JSON object',
    ],
    ['missing cohort in rolling marker', rollingBody({ fingerprint: 'abc' }), 'missing `cohort`'],
    [
      'reserved all in rolling marker',
      rollingBody({ cohort: 'all' }),
      'lowercase named cohort id or `default`',
    ],
    [
      'reserved release in rolling marker',
      rollingBody({ cohort: 'release' }),
      'lowercase named cohort id or `default`',
    ],
    [
      'uppercase cohort in rolling marker',
      rollingBody({ cohort: 'SDK' }),
      'lowercase named cohort id or `default`',
    ],
    [
      'multiple cut markers',
      `${cutBody({ cut_id: 'c1', head_branch: 'a', cut_base_branch: 'main', base_branch: 'main' })}\n${cutBody({ cut_id: 'c2', head_branch: 'b', cut_base_branch: 'main', base_branch: 'main' })}`,
      'multiple frozen cut metadata markers',
    ],
    [
      'unclosed cut marker',
      '<!-- monochange:cut-meta:start {"cut_id":"c1"} -->',
      'malformed or unclosed frozen cut metadata marker',
    ],
    [
      'stray cut end marker',
      '<!-- something monochange:cut-meta:end -->',
      'malformed or unclosed frozen cut metadata marker',
    ],
    [
      'comment close inside cut marker',
      '<!-- monochange:cut-meta:start {"cut_id":"c1"} --> text monochange:cut-meta:end -->',
      'malformed frozen cut metadata marker',
    ],
    [
      'invalid JSON in cut marker',
      '<!-- monochange:cut-meta:start {bad} monochange:cut-meta:end -->',
      'malformed JSON in frozen cut metadata marker',
    ],
    [
      'non-object JSON in cut marker',
      '<!-- monochange:cut-meta:start "str" monochange:cut-meta:end -->',
      'frozen cut metadata marker must contain a JSON object',
    ],
    [
      'slash in cut_id',
      cutBody({
        cut_id: 'sdk/c1',
        head_branch: 'monochange/release/sdk/c1',
        cut_base_branch: 'main',
        base_branch: 'main',
      }),
      '`cut_id`',
    ],
    [
      'traversal in cut_id',
      cutBody({
        cut_id: '..',
        head_branch: 'monochange/release/..',
        cut_base_branch: 'main',
        base_branch: 'main',
      }),
      '`cut_id`',
    ],
    [
      'missing head_branch in cut marker',
      cutBody({ cut_id: 'c1', cut_base_branch: 'main', base_branch: 'main' }),
      '`head_branch`',
    ],
    [
      'missing cut_base_branch in cut marker',
      cutBody({ cut_id: 'c1', head_branch: 'monochange/release/c1', base_branch: 'main' }),
      '`cut_base_branch`',
    ],
    [
      'missing base_branch in cut marker',
      cutBody({ cut_id: 'c1', head_branch: 'monochange/release/c1', cut_base_branch: 'main' }),
      '`base_branch`',
    ],
    [
      'reserved default in cut marker cohort',
      cutBody({
        cut_id: 'c1',
        head_branch: 'monochange/release/c1',
        cut_base_branch: 'main',
        base_branch: 'main',
        cohort: 'default',
      }),
      'cannot be reserved',
    ],
    [
      'null cohort in cut marker',
      cutBody({
        cut_id: 'c1',
        head_branch: 'monochange/release/c1',
        cut_base_branch: 'main',
        base_branch: 'main',
        cohort: null,
      }),
      'cannot be reserved',
    ],
  ])('rejects %s', (_label, body, expectedMessage) => {
    const result = parsePullRequestMetadata(body);
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason).toContain(expectedMessage);
    }
  });
});

describe('validatePullRequestCohort', () => {
  const repo = {
    clone_url: 'https://github.com/example/project.git',
    full_name: 'example/project',
  };

  function makePr(options: { body?: string | null; headRef: string; baseRef?: string }) {
    return {
      number: 42,
      body: options.body ?? null,
      base: { ref: options.baseRef ?? 'main', repo },
      head: { ref: options.headRef, sha: 'abc123', repo },
    };
  }

  it('accepts unmarked legacy PRs only when no cohort selector is supplied and preserves literal startsWith', () => {
    expect(
      validatePullRequestCohort({
        cohort: undefined,
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({ headRef: 'monochange/release/release' }),
      }),
    ).toBeUndefined();

    expect(
      validatePullRequestCohort({
        cohort: undefined,
        headBranchPrefix: 'release-',
        pullRequest: makePr({ headRef: 'release-v1' }),
      }),
    ).toBeUndefined();

    expect(() =>
      validatePullRequestCohort({
        cohort: undefined,
        headBranchPrefix: 'release-',
        pullRequest: makePr({ headRef: 'other-v1' }),
      }),
    ).toThrow('does not start with release-');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'release-',
        pullRequest: makePr({
          headRef: 'release-sdk',
          body: rollingBody({ cohort: 'sdk' }),
        }),
      }),
    ).toThrow('does not match head branch prefix release-/');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'default',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({ headRef: 'monochange/release/release' }),
      }),
    ).toThrow('missing authoritative cohort metadata');
  });

  it('validates rolling named and default PRs and rejects branch or cohort mismatches', () => {
    expect(
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk',
          body: rollingBody({ cohort: 'sdk', fingerprint: 'fp-1' }),
        }),
      }),
    ).toBe('sdk');

    expect(
      validatePullRequestCohort({
        cohort: 'default',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/custom-release',
          body: rollingBody({ cohort: 'default' }),
        }),
      }),
    ).toBe('default');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release',
        pullRequest: makePr({
          headRef: 'monochange/release-extra/sdk',
          body: rollingBody({ cohort: 'sdk' }),
        }),
      }),
    ).toThrow('does not match head branch prefix');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk-extra',
          body: rollingBody({ cohort: 'sdk' }),
        }),
      }),
    ).toThrow('does not match expected `monochange/release/sdk`');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'default',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk/cut-1',
          body: rollingBody({ cohort: 'default' }),
        }),
      }),
    ).toThrow('must be a single branch segment');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'web',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk',
          body: rollingBody({ cohort: 'sdk' }),
        }),
      }),
    ).toThrow('belongs to cohort `sdk`, expected `web`');
  });

  it('validates frozen cut PRs including cut_base_branch and rejects mismatches or invalid metadata', () => {
    expect(
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk/cut-1',
          baseRef: 'cut-base/sdk',
          body: cutBody({
            cut_id: 'cut-1',
            head_branch: 'monochange/release/sdk/cut-1',
            cut_base_branch: 'cut-base/sdk',
            base_branch: 'main',
            cohort: 'sdk',
          }),
        }),
      }),
    ).toBe('sdk');

    expect(
      validatePullRequestCohort({
        cohort: undefined,
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/cut-1',
          baseRef: 'main',
          body: cutBody({
            cut_id: 'cut-1',
            head_branch: 'monochange/release/cut-1',
            cut_base_branch: 'main',
            base_branch: 'main',
          }),
        }),
      }),
    ).toBe('default');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk/cut-1',
          body: cutBody({
            cut_id: 'cut-1',
            head_branch: 'monochange/release/sdk/other',
            cut_base_branch: 'main',
            base_branch: 'main',
            cohort: 'sdk',
          }),
        }),
      }),
    ).toThrow('`head_branch` `monochange/release/sdk/other` does not match expected');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk/actual',
          body: cutBody({
            cut_id: 'cut-1',
            head_branch: 'monochange/release/sdk/cut-1',
            cut_base_branch: 'main',
            base_branch: 'main',
            cohort: 'sdk',
          }),
        }),
      }),
    ).toThrow('pull request head branch `monochange/release/sdk/actual` does not match');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk/cut-1',
          baseRef: 'main',
          body: cutBody({
            cut_id: 'cut-1',
            head_branch: 'monochange/release/sdk/cut-1',
            cut_base_branch: 'release-1',
            base_branch: 'main',
            cohort: 'sdk',
          }),
        }),
      }),
    ).toThrow('does not match frozen cut metadata `cut_base_branch`');

    expect(() =>
      validatePullRequestCohort({
        cohort: undefined,
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk',
          body: '<!-- monochange:cohort-meta {invalid} -->',
        }),
      }),
    ).toThrow('invalid metadata');

    const combinedCutBody = [
      '<!-- monochange:cohort-meta {"cohort":"sdk"} -->',
      '<!-- monochange:cut-meta:start {"cut_id":"v2.0.0","base_branch":"main","cut_base_branch":"release/sdk/v2.0.0","head_branch":"monochange/release/sdk/v2.0.0","cut_base_commit":"0123456789abcdef0123456789abcdef01234567","targets":["sdk@2.0.0"],"cohort":"sdk"} monochange:cut-meta:end -->',
    ].join('\n');

    expect(
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk/v2.0.0',
          baseRef: 'release/sdk/v2.0.0',
          body: combinedCutBody,
        }),
      }),
    ).toBe('sdk');

    expect(() =>
      validatePullRequestCohort({
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequest: makePr({
          headRef: 'monochange/release/sdk',
          baseRef: 'release/sdk/v2.0.0',
          body: combinedCutBody,
        }),
      }),
    ).toThrow('does not match frozen cut metadata `head_branch`');
  });
});

describe('listAllOpenPullRequests', () => {
  it('fetches every page past 100 entries and deduplicates PR numbers across pages', async () => {
    const page1 = Array.from({ length: 100 }, (_, index) =>
      makeCandidate({ number: index + 1, ref: `feat/pr-${index + 1}` }),
    );
    const page2 = [
      makeCandidate({ number: 100, ref: 'feat/pr-100' }),
      makeCandidate({ number: 101, ref: 'monochange/release/sdk' }),
    ];
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: page1 })
      .mockResolvedValueOnce({ data: page2 });
    const octokit = { rest: { pulls: { list } } } as unknown as GitHubClient;

    const result = await listAllOpenPullRequests({
      octokit,
      owner: 'example',
      repo: 'project',
      baseBranch: 'main',
    });

    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenNthCalledWith(1, {
      owner: 'example',
      repo: 'project',
      state: 'open',
      base: 'main',
      per_page: 100,
      page: 1,
    });
    expect(list).toHaveBeenNthCalledWith(2, {
      owner: 'example',
      repo: 'project',
      state: 'open',
      base: 'main',
      per_page: 100,
      page: 2,
    });
    expect(result).toHaveLength(101);
    expect(result.at(-1)?.number).toBe(101);
  });
});

describe('selectReleasePullRequestCandidate', () => {
  it('preserves legacy selection when no cohort is supplied and rejects ambiguous matches', () => {
    const legacy = makeCandidate({ number: 10, ref: 'monochange/release/release' });
    const closed = makeCandidate({ number: 11, ref: 'monochange/release/old', state: 'closed' });
    const wrongBase = makeCandidate({
      number: 12,
      ref: 'monochange/release/other',
      base: { ref: 'develop', repo: { full_name: 'example/project' } },
    });
    const nonMatchingPrefix = makeCandidate({ number: 13, ref: 'feat/release' });

    expect(
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: undefined,
        headBranchPrefix: 'monochange/release/',
        pullRequests: [closed, wrongBase, nonMatchingPrefix, legacy],
        repositoryFullName: 'example/project',
      }),
    ).toEqual(legacy);

    const customPrefixLegacy = makeCandidate({ number: 15, ref: 'release-v1' });
    expect(
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: undefined,
        headBranchPrefix: 'release-',
        pullRequests: [nonMatchingPrefix, customPrefixLegacy],
        repositoryFullName: 'example/project',
      }),
    ).toEqual(customPrefixLegacy);

    const minimalSummary: GitHubPullSummary = {
      number: 14,
      html_url: 'https://github.com/example/project/pull/14',
      head: { ref: 'monochange/release/minimal' },
    };

    expect(
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: undefined,
        headBranchPrefix: 'monochange/release/',
        pullRequests: [minimalSummary],
        repositoryFullName: 'example/project',
      }),
    ).toEqual(minimalSummary);

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: undefined,
        headBranchPrefix: 'monochange/release/',
        pullRequests: [legacy, minimalSummary],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('found 2. Candidates: #10 monochange/release/release');
  });

  it('ignores cross-repository PRs when disallowed and allows them when enabled', () => {
    const forkPr = makeCandidate({
      number: 20,
      ref: 'monochange/release/sdk',
      body: rollingBody({ cohort: 'sdk' }),
      head: { ref: 'monochange/release/sdk', repo: { full_name: 'fork/project' } },
    });
    const deletedForkPr = makeCandidate({
      number: 21,
      ref: 'monochange/release/sdk',
      body: rollingBody({ cohort: 'sdk' }),
      head: { ref: 'monochange/release/sdk', repo: null },
    });
    const sameRepoPr = makeCandidate({
      number: 22,
      ref: 'monochange/release/sdk',
      body: rollingBody({ cohort: 'sdk' }),
    });
    const forkWithoutBaseRepo: GitHubPullSummary = {
      number: 23,
      html_url: 'https://github.com/example/project/pull/23',
      body: rollingBody({ cohort: 'sdk' }),
      head: { ref: 'monochange/release/sdk', repo: { full_name: 'fork/project' } },
    };

    expect(
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [forkPr, deletedForkPr, sameRepoPr],
        repositoryFullName: 'example/project',
      }),
    ).toEqual(sameRepoPr);

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: undefined,
        headBranchPrefix: 'monochange/release/',
        pullRequests: [forkPr],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('Ignored 1 cross-repository pull request because allow-cross-repository is false.');

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [forkPr, forkWithoutBaseRepo],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('Ignored 2 cross-repository pull requests because allow-cross-repository is false.');

    expect(
      selectReleasePullRequestCandidate({
        allowCrossRepository: true,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [forkPr],
        repositoryFullName: 'example/project',
      }),
    ).toEqual(forkPr);

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: undefined,
        headBranchPrefix: 'monochange/release/',
        pullRequests: [],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('Expected exactly one open release pull request targeting main, found 0.');
  });

  it('selects unique cohort across siblings, implicit default cuts, and unmarked non-matching legacy PRs', () => {
    const unmarkedLegacy = makeCandidate({
      number: 30,
      ref: 'monochange/release/release',
      body: 'Legacy release PR mentioning sdk in prose',
    });
    const sdkPr = makeCandidate({
      number: 31,
      ref: 'monochange/release/sdk',
      body: rollingBody({ cohort: 'sdk', fingerprint: 'v1' }),
    });
    const siblingPr = makeCandidate({
      number: 32,
      ref: 'monochange/release/sdk-extra',
      body: rollingBody({ cohort: 'sdk-extra' }),
    });
    const defaultCutPr = makeCandidate({
      number: 33,
      ref: 'monochange/release/cut-1',
      body: cutBody({
        cut_id: 'cut-1',
        head_branch: 'monochange/release/cut-1',
        cut_base_branch: 'main',
        base_branch: 'main',
      }),
    });

    expect(
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [unmarkedLegacy, siblingPr, defaultCutPr, sdkPr],
        repositoryFullName: 'example/project',
      }),
    ).toEqual(sdkPr);

    expect(
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'default',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [siblingPr, sdkPr, defaultCutPr],
        repositoryFullName: 'example/project',
      }),
    ).toEqual(defaultCutPr);

    const noBaseCandidate: GitHubPullSummary = {
      number: 34,
      html_url: 'https://github.com/example/project/pull/34',
      body: cutBody({
        cut_id: 'cut-2',
        head_branch: 'monochange/release/cut-2',
        cut_base_branch: 'main',
        base_branch: 'main',
      }),
      head: { ref: 'monochange/release/cut-2' },
    };

    expect(
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'default',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [noBaseCandidate],
        repositoryFullName: 'example/project',
      }),
    ).toEqual(noBaseCandidate);
  });

  it('fails closed on missing, invalid, mismatched, or duplicate cohort matches', () => {
    const unmarkedSdk = makeCandidate({
      number: 40,
      ref: 'monochange/release/sdk',
      body: 'Title/prose says sdk but has no marker',
    });
    const unmarkedSdkCut = makeCandidate({
      number: 41,
      ref: 'monochange/release/sdk/cut-1',
      body: null,
    });
    const unmarkedDefault = makeCandidate({
      number: 42,
      ref: 'monochange/release/release',
      body: null,
    });
    const invalidMeta = makeCandidate({
      number: 43,
      ref: 'monochange/release/web',
      body: '<!-- monochange:cohort-meta {bad} -->',
    });
    const branchMismatch = makeCandidate({
      number: 44,
      ref: 'monochange/release/other',
      body: rollingBody({ cohort: 'sdk' }),
    });
    const sdkRolling = makeCandidate({
      number: 45,
      ref: 'monochange/release/sdk',
      body: rollingBody({ cohort: 'sdk' }),
    });
    const sdkCut = makeCandidate({
      number: 46,
      ref: 'monochange/release/sdk/cut-1',
      body: cutBody({
        cut_id: 'cut-1',
        head_branch: 'monochange/release/sdk/cut-1',
        cut_base_branch: 'main',
        base_branch: 'main',
        cohort: 'sdk',
      }),
    });

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [unmarkedSdk],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('missing authoritative cohort metadata');

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [unmarkedSdkCut],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('missing authoritative cohort metadata');

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'default',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [unmarkedDefault],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('missing authoritative cohort metadata');

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [invalidMeta],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('has invalid metadata');

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [branchMismatch],
        repositoryFullName: 'example/project',
      }),
    ).toThrow('failed metadata validation');

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'sdk',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [sdkRolling, sdkCut],
        repositoryFullName: 'example/project',
      }),
    ).toThrow(
      'Expected exactly one open release pull request for cohort `sdk` targeting main, found 2.',
    );

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'web',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [sdkRolling],
        repositoryFullName: 'example/project',
      }),
    ).toThrow(
      'Expected exactly one open release pull request for cohort `web` targeting main, found 0.',
    );

    expect(() =>
      selectReleasePullRequestCandidate({
        allowCrossRepository: false,
        baseBranch: 'main',
        cohort: 'default',
        headBranchPrefix: 'monochange/release/',
        pullRequests: [unmarkedSdkCut],
        repositoryFullName: 'example/project',
      }),
    ).toThrow(
      'Expected exactly one open release pull request for cohort `default` targeting main, found 0.',
    );
  });
});
