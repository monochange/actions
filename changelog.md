# Changelog

All notable changes to this project will be documented in this file.

This changelog is managed by [monochange](https://github.com/monochange/monochange).

## [0.13.0](https://github.com/monochange/actions/releases/tag/v0.13.0) (2026-12-29)

### 💥 Breaking Change

#### Track monochange 0.27.1

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #195](https://github.com/monochange/actions/pull/195)

The bundled setup now downloads monochange 0.27.1. This crosses the breaking 0.27.0 release, which changed how the CLI formats TOML and detects JavaScript and TypeScript exports. Review formatting and change classification if your workflow relies on the previous results.

The pinned CLI supports release cohorts, numbered cut refreshes, and publishing from a selected ref. A CLI already on `PATH` still takes precedence.

`post-merge-release` now skips when monochange reports that the selected ref has no release record. Invalid records still fail before tagging or publishing.

### 🚀 Feature

#### Publish packages from post-merge-release

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #182](https://github.com/monochange/actions/pull/182)

`post-merge-release` now accepts an opt-in `publish-packages` input (default `false`) that runs `monochange step publish-packages` after publishing the provider release and forwards the publish action's package selection and output flags.

It also exposes `release-published` and `packages-published` outputs. `published` remains as a deprecated alias of `release-published`; switch workflows that read `published` to `release-published` for provider release status and use `packages-published` for registry package publication.

#### Forward publish-packages inputs and honor fail-if-missing

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #182](https://github.com/monochange/actions/pull/182)

`publish-packages` now forwards `package` as `--package`, supports and forwards `group` (`--group`) and `ecosystem` (`--ecosystem`), and wires `format`, `resume`, `all`, `stream-output`, and `output` to the matching CLI flags.

`fail-if-missing` now inspects the release record: when no record exists it fails if `fail-if-missing` is true, and otherwise skips cleanly with `result: skipped`, `has-release-record: false`, `json: null`, and a summary. Malformed or unreadable records and other CLI failures still fail the action.

- **Add cohort filtering and cohort/tags outputs to post-merge-release.** post-merge-release now accepts an optional cohort filter and emits cohort and tags outputs from the inspected release record. A nonempty cohort input skips tagging and publishing before any write or publish command unless the record cohort matches; records without a cohort report `default`. Named cohort IDs must match `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`, and `default` is allowed as a filter. `default`, `all`, and `release` are reserved in a record. Non-object records and malformed cohort values or filters fail before side effects. The tags output is the JSON map of tagged release target ids to tag names, omitting untagged targets. Skipped, dry-run, and failed runs emit an empty cohort and empty tag map so downstream deployment jobs can gate on result == success.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #184](https://github.com/monochange/actions/pull/184)
- **Add optional cohort PR selection and cohort output to merge.** The `merge` action now accepts an optional `cohort` input (a lowercase named cohort id or `default`) and emits a `cohort` output when authoritative rolling (`monochange:cohort-meta`), frozen cut (`monochange:cut-meta`), or matching combined cohort+cut PR metadata identifies the release cohort. Auto-detection now paginates across all open pull request pages targeting `base-branch`, enforces exact `head-branch-prefix` path-component matching for cohort selection, verifies explicit and event-derived pull requests against any supplied cohort selector before checks, hooks, or git operations (and again before the final fast-forward push), and fails closed on missing, invalid, ambiguous, or branch-mismatched metadata. Omitting `cohort` preserves legacy literal-prefix single-PR selection for unmarked release pull requests across all pages.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #185](https://github.com/monochange/actions/pull/185)
- **Add optional cohort selection and cohort output to release-pr.** The `release-pr` action now accepts an optional `cohort` selector (a lowercase named cohort id or `default`), validates and trims it using the shared selector rules, and forwards it as `--cohort <id>` to `monochange step open-release-request` including dry-run previews. Omitting `cohort` preserves the existing arguments and outputs. On success the new `cohort` output comes from the explicit selector or the authoritative CLI response, conflicting explicit responses fail, and dry-run or failed runs emit an empty value. Cohort selection requires a cohort-capable monochange CLI.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #186](https://github.com/monochange/actions/pull/186)
- **Scope authorized comment refreshes to the triggering pull request.** Authorized `release-pr` comment refreshes now target the triggering pull request number instead of using an unscoped refresh when the resolved monochange CLI supports `--pull-request` (and `--cohort` for an explicit cohort). Missing CLI capability fails with upgrade advice rather than falling back; legacy 0.26.0-style CLIs keep the unnumbered refresh only when no cohort is selected.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #187](https://github.com/monochange/actions/pull/187)
#### Release one cohort with hosted-release

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #189](https://github.com/monochange/actions/pull/189)

`hosted-release` has a `cohort` input, with the same validation as in `release-pr`. It passes `--cohort <id>` to every release step or to your `release-command`, and reports the released cohort in the new `cohort` output. Before, the action always failed in a repository with cohorts, because monochange requires a cohort there.

This needs a CLI that supports cohorts. Without the input, the action runs the same commands as before.

### 🐛 Fixed

- **Report net pull request severity and surface missing or understated breaking changesets for review.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #175](https://github.com/monochange/actions/pull/175)
- **Deprecate target-branch in post-merge-release.** `post-merge-release` no longer forwards `--branch` to `monochange step release-record` or `monochange step tag-release`, because neither command accepts a branch option. The `target-branch` input is deprecated and ignored, and setting it emits a warning. Remove `target-branch` from workflows and rely on the inspected merge commit or `ref`.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #182](https://github.com/monochange/actions/pull/182)
- **Remove the unused publish-packages id input.** The `publish-packages` action's `id` input was never read and has no matching CLI flag, so it has been removed. Remove `id` from publish-packages workflows and use `package` or `group` instead.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #182](https://github.com/monochange/actions/pull/182)
- **Honor skip-labels in changeset-policy without an invalid flag.** `changeset-policy` no longer passes the unsupported `--skip-label` flag to `monochange step affected-packages`. It now evaluates `skip-labels` locally: when any `labels` entry is also in `skip-labels`, it sets `result: skipped` with a clear summary and does not run monochange. Otherwise it forwards only the pull request labels as `--label`; skip labels configured in `[changesets.affected].skip_labels` still apply inside monochange. No workflow input rename is needed.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #182](https://github.com/monochange/actions/pull/182)
- **Forward non-HEAD refs through publish-packages and post-merge-release.** Use the selected ref for release-record inspection and forward it as --from to publish-packages and as --from-ref to publish-release for non-HEAD refs. Preflight CLI flag support and checkout HEAD matching before tagging or publishing when package publishing is requested, failing with actionable upgrade/checkout guidance instead of falling back to HEAD, while preserving HEAD invocations and absent/synced record skips.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #183](https://github.com/monochange/actions/pull/183)
#### Prepare and commit releases in release-pr and open-next-cut

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #188](https://github.com/monochange/actions/pull/188)

`release-pr` now runs `prepare-release` and `commit-release` before `open-release-request`, so it works on a fresh runner instead of failing with "requires a previous `PrepareRelease` step". `open-next-cut` in `post-merge-release` commits the release too, so its release record exists and the release can be tagged later. It also passes the cohort of the release that was just published.

- An open frozen cut still only gets a new status banner unless you refresh it.
- A release that an earlier step prepared in the same checkout isn't prepared again. It is now committed with its release record before its pull request is opened.
- `release-pr` succeeds with `result: skipped` when there is nothing to release.
- A failed `open-next-cut` is now a warning instead of a message that looks like an empty release.
- Commits use `github-actions[bot]` when the runner has no git identity. A configured identity is never overridden.

#### Read release request outputs from the JSON that monochange prints

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #189](https://github.com/monochange/actions/pull/189)

`release-pr` and `open-release-request` read field names that monochange never prints, so `head-branch`, `base-branch`, `release-request-number`, and `release-request-url` were always empty. `release-pr` also left `cohort` empty when a `/refresh` comment ran without the `cohort` input.

- `head-branch` and `base-branch` are now set for every release request, and `cohort` for every named cohort that is prepared.
- `release-request-number` and `release-request-url` are set for a frozen cut that was already open. For a pull request that was just created or updated, they need a CLI newer than 0.27.0 and stay empty with an older one.
- When a frozen cut is merged but not tagged yet, monochange skips the release. `release-pr`, `open-release-request`, and `hosted-release` now succeed with `result: skipped` and a warning. Before, the first two claimed `success` and `hosted-release` failed. `open-next-cut` in `post-merge-release` warns too.

- **Declare the outputs that the release actions really set.** `open-release-request` now declares `head-branch`, `base-branch`, `release-request-number`, and `release-request-url`, and the root action declares the last two. It no longer declares `summary`, `has-release-record`, `tags`, `tag`, `ready`, and `output-path`, which it never set. `tag-release`, `release-record`, and `release-preview` also no longer declare outputs that were always empty.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #189](https://github.com/monochange/actions/pull/189)
#### Declare the merge-method input in the merge action

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #196](https://github.com/monochange/actions/pull/196)

The `merge` action now declares `merge-method` with a `fast-forward` default, matching the runtime default. Workflows using the standalone merge action no longer fail with `Input required and not supplied: merge-method` when they omit the input.

The release PR merge workflow now passes `merge-method: fast-forward` explicitly so the pinned action release keeps working.

Declare previously missing inputs in their variant metadata: `github-token` for `open-release-request`, `diff` for `release-preview`, `format` for `post-merge-release`, and `readiness` for `publish-plan`. A new metadata test fails when a variant reads an input its `action.yml` does not declare.

## [0.12.7](https://github.com/monochange/actions/releases/tag/v0.12.7) (2026-12-13)

### 🐛 Fixed

#### Reduce action subprocess, API, and bundle overhead

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #169](https://github.com/monochange/actions/pull/169)

Optimize runtime execution and trim unused code across the published GitHub Actions bundle:

- Buffer child process output with `Buffer[]` and `Buffer.concat` in `src/shared/exec.ts` instead of repeated string concatenation.
- Eliminate redundant `git rev-parse`, `git merge-base`, and `octokit.rest.pulls.get` calls in the `merge` and `fail-when` actions, and lazily resolve GitHub context and the `monochange` binary in `ci` only when needed.
- Cache the `gh` CLI environment once per run and short-circuit release-record lookup in `publish-draft-releases`.
- Deduplicate shared `isRecord`, `parseRepository`, and `getOptionalInput` helpers across actions, and remove dead `Summary` and `runMcCommand`/`runMcJsonCommand` exports from the shared runtime.

## [0.12.6](https://github.com/monochange/actions/releases/tag/v0.12.6) (2026-12-11)

### 🐛 Fixed

- **Pin monochange CLI 0.26.0 in package manifest, workspace allowlist, lockfile, and bundled action fallback.** `setup-monochange` now downloads monochange 0.26.0, and the bundled fallback release and SHA-512 integrities move with it. monochange 0.26.0 keeps the `monochange.toml` schema and CLI flags these actions call, so the variant surface is unchanged.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #166](https://github.com/monochange/actions/pull/166)

## [0.12.5](https://github.com/monochange/actions/releases/tag/v0.12.5) (2026-12-04)

### 🐛 Fixed

- **Forward CLI stderr in the ci action, fix on-error fallback wording, hand off the decision ledger to verify, and pin monochange 0.24.0.** `setup-monochange` now downloads monochange 0.24.0, the first release containing [monochange#926](https://github.com/monochange/monochange/pull/926).
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #157](https://github.com/monochange/actions/pull/157)

#### Speed up `publish-draft-releases`, `post-merge-release`, and `ci` verify runtime:

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #158](https://github.com/monochange/actions/pull/158)

- Parse `.monochange/releases/*.json` in-process in `publish-draft-releases` instead of spawning `jq`, and publish related draft releases concurrently.
- Reuse a single detached git worktree across `sync-release` and `open-next-cut` in `post-merge-release`.
- Run pending `monochange ci verify` checks concurrently instead of sequentially.

#### Replace Actions SDK dependencies with native Node 24 shims, lazy action dispatch, and atomic CLI caching

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #159](https://github.com/monochange/actions/pull/159)

Replaces the heavy `@actions/github`, `@actions/core`, and `@actions/exec` runtime bundles with zero-dependency native Node 24 implementations (`src/shared/github.ts`, `src/shared/actions-core.ts`, `src/shared/actions-exec.ts`), switches `src/main.ts` to lazy dynamic-`import()` dispatch across all 18 action variants, and enables minification and tree-shaking in `tsdown.config.ts`.

Also caches downloaded `monochange` binaries atomically under `tmpdir()` with `.integrity` verification, exports the verified binary directory onto `PATH` via `core.addPath` for downstream steps, parallelizes independent GitHub API and git calls, and batches `git fetch` and `cherry-pick` operations in `merge`.

## [0.12.4](https://github.com/monochange/actions/releases/tag/v0.12.4) (2026-11-28)

### 🚀 Feature

- **Add `sync-release` variant and frozen release cut support (`--refresh`, `--banner-only`, post-merge chaining).** Adds the `sync-release` GitHub Action variant (`monochange/actions/sync-release`) to replay published cut release bookkeeping onto the base branch and open/update the coalesced sync pull request (`monochange/sync-release`) via a single `open-sync-request` invocation (or standalone `sync-release` when `open-request` is `false`). Also adds `refresh`, `banner-only`, `from`, and authorized `/refresh` PR comment trigger support (including `write` permission) to `release-pr` and `hosted-release`, and updates `post-merge-release` to skip synced bookkeeping commits (`synced_from_commit`), fail without follow-on steps if publishing fails, and optionally chain `open-sync-request` and `open-next-cut` from clean default-branch worktrees.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #148](https://github.com/monochange/actions/pull/148)

### 🐛 Fixed

- **Ignore skipped conclusions in ci/verify so unrun jobs are not recorded as verified outcomes.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #146](https://github.com/monochange/actions/pull/146)

## [0.12.3](https://github.com/monochange/actions/releases/tag/v0.12.3) (2026-11-25)

### 🐛 Fixed

#### Restore the internal `name` selector for path actions

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #144](https://github.com/monochange/actions/pull/144)

`publish-draft-releases/action.yml` did not declare the internal `name` input, and the runner does not set `GITHUB_ACTION_PATH` for `node24` actions. A `uses: monochange/actions/publish-draft-releases@v0.12.2` step therefore exited with `Unsupported action variant`. The action now declares `name: publish-draft-releases` like its siblings.

The same missing selector existed in the other path actions that had not declared it, so every active variant now declares a `name` default matching its directory, and a layout test derives the variant list from disk and enforces the selector and dispatcher coverage.

## [0.12.2](https://github.com/monochange/actions/releases/tag/v0.12.2) (2026-11-25)

### 🚀 Feature

- **Add the publish-draft-releases action variant.** Publishes the draft GitHub releases for a release, including every target whose `release` flag is true in the matching `.monochange/releases/*/release.json` record. The action retries HTTP 5xx, rate limiting, and network errors with exponential backoff, fails at once on 4xx, reads every release back to confirm it is public, and marks only the primary tag as latest.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #142](https://github.com/monochange/actions/pull/142)

## [0.12.1](https://github.com/monochange/actions/releases/tag/v0.12.1) (2026-11-25)

### 🐛 Fixed

- **Set the publish-readiness ready output from the CLI status.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #131](https://github.com/monochange/actions/pull/131)
- **Load action metadata after removing GitHub expressions from descriptions.** GitHub evaluates `${{ }}` in action metadata, so the literal `${{ toJSON(needs) }}` in the root and `ci` `needs` input descriptions failed with `Unrecognized named-value: needs` and stopped the action from loading. Both descriptions now name `toJSON(needs)` as plain text, and a test rejects any `${{` in an action metadata description.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #141](https://github.com/monochange/actions/pull/141)

## [0.12.0](https://github.com/monochange/actions/releases/tag/v0.12.0) (2026-11-08)

### 💥 Breaking Change

#### Replace the `ci` action engine with the `monochange ci` CLI

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #122](https://github.com/monochange/actions/pull/122)

The `ci` action is now a thin wrapper. Job rules live in the consumer's `monochange.toml` under `[ci.jobs.*]`, and the CLI owns git diffing, provider calls, memory, learned rules, and verification.

This breaks the published `ci` contract:

- `mode` accepts `decide` (default), `verify`, or `check`. The old `analytics` and `auth` modes are now `monochange ci analytics` and `monochange ci auth` in the CLI.
- `decide` evaluates every configured job in one call and replaces the per-invocation `job`, `paths`, `packages`, `unconditional*`, `max-skips-on-main`, `max-duration-minutes`, `duration-minutes`, `memory-path`, `suggestion`, and `verdict-class` inputs with `[ci]` configuration.
- `decide` outputs `decisions` (JSON object of job id to boolean), `affected-packages` (JSON array), and `run-all` instead of `decision`, `should-run`, `unconditional`, `reason`, and the analytics counters.
- `verify` takes `needs` (`${{ toJSON(needs) }}`) and the gate's `decisions` output, then records each job outcome through the CLI. `check` takes `workflow` paths and validates the `[ci]` wiring.
- Workflows gate jobs with `if: needs.gate.outputs.run-all == 'true' || fromJSON(needs.gate.outputs.decisions)['<job-id>']`.

The action now pins monochange CLI 0.21.1, the first release that ships `monochange ci`. Re-pin the action SHA after this release to adopt it.

## [0.11.1](https://github.com/monochange/actions/releases/tag/v0.11.1) (2026-11-07)

### 🚀 Feature

- **add the `monochange/actions/ci` conditional CI gatekeeper, outcome verifier, and repo-scoped analytics action.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #120](https://github.com/monochange/actions/pull/120)

## [0.11.0](https://github.com/monochange/actions/releases/tag/v0.11.0) (2026-11-04)

### 💥 Breaking Change

#### Require fresh PR head checks after rebase or cherry-pick preparation before merging

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #113](https://github.com/monochange/actions/pull/113)

Rebase and cherry-pick preparation now push the generated commit to the PR branch and return `result: updated` with `merged: false`. Wait for checks on the new `head-sha`, then run the action again to fast-forward that exact checked commit. A head already based on the base branch is fast-forwarded without replaying it again, including in cherry-pick mode.

Update workflows that expected preparation and merging in one run to handle `updated` and trigger the later merge run. Use a token that starts PR checks when the head is pushed. Post-update scripts and workflows dispatched on the base branch do not authorize an immediate merge. Dry runs now leave both branches unchanged.

#### Track the monochange 0.21.0 CLI release

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #102](https://github.com/monochange/actions/pull/102)

The actions development and release tooling now resolves monochange 0.21.0, including Swift, CocoaPods and Gradle configuration support. This follows the breaking CLI release baseline. After the next maintainer-controlled actions release, pin its immutable commit SHA to adopt that CLI baseline; the existing action inputs remain supported.

### 🐛 Fixed

- **Pin automatic CLI setup to the action release and verify archive integrity before execution.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #109](https://github.com/monochange/actions/pull/109)
- **Collect every legacy commit status before evaluating merge checks.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #111](https://github.com/monochange/actions/pull/111)
- **Require HTTPS without embedded credentials for hosted release requests.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #112](https://github.com/monochange/actions/pull/112)
- **Scope release-request GitHub tokens to the CLI child process instead of persisting them in later job steps.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #115](https://github.com/monochange/actions/pull/115)
- **read pnpm 12 multi-document lockfiles when binding the monochange CLI release.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #118](https://github.com/monochange/actions/pull/118)
- **keep the pnpm lockfile readable by GitHub's dependency graph.**
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #119](https://github.com/monochange/actions/pull/119)
- **Enforce merge authorization, check policy, and dry-run before branch updates and hooks.** The merge action rejects unauthorized actors and blocked checks before creating its git workspace. Dry-run never rebases or pushes either branch, runs a post-update script, or dispatches a workflow. Post-update scripts receive only executable-path, locale, and temporary-directory variables instead of inheriting action inputs and job credentials.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #114](https://github.com/monochange/actions/pull/114)

## [0.10.1](https://github.com/monochange/actions/releases/tag/v0.10.1) (2026-10-21)

### 🚀 Feature

#### Create release commits and pull requests through monochange.dev

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #88](https://github.com/monochange/actions/pull/88)

The new `hosted-release` variant prepares the release in the workflow, then lets monochange.dev create the release commit and the release pull request through the monochange GitHub App. The commit is verified by GitHub, the pull request triggers the repository's normal workflows, and the job needs no personal access token.

```yaml
jobs:
  release-pr:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: read
      id-token: write
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 0
          fetch-tags: true
      - id: release
        uses: monochange/actions/hosted-release@v0
        with:
          release-command: release
```

- `release-command` runs the repository's own `monochange.toml` command with `MONOCHANGE_RELEASE_BACKEND=hosted`, so its `Command` steps and `stage_all` run as they do locally. It requires monochange 0.20.0 or newer. Without it, the action runs the built-in prepare, commit, and open release steps.
- `github-token` is passed to monochange as `GITHUB_TOKEN`. With `contents: write`, monochange 0.20.0 or newer uploads the release files as a git tree, so monochange.dev receives only the tree id.

- Install the monochange GitHub App on the repository and grant `id-token: write`; the action fails early with that instruction when the job cannot mint an OIDC token.
- Requires monochange 0.17.0 or newer. The action drives the CLI's hosted `CommitRelease` and `OpenReleaseRequest` backends instead of calling the endpoints itself.
- `hosted-url` (default `https://monochange.dev`) selects the deployment; the OIDC audience is its host.
- Outputs `commit-sha`, `verified`, `head-branch`, `base-branch`, `pull-request-number`, and `pull-request-url`, read back from GitHub. The step fails when GitHub does not verify the release commit.
- Failed hosted requests keep the CLI error and add the next step to take, such as installing the app (HTTP 404), clearing a release branch that moved (HTTP 409), or keeping workflow changes out of the release (HTTP 422).

### 📝 Changed

#### Keep change-classification comments specific to the pull request

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #75](https://github.com/monochange/actions/pull/75)

The `change-classification` action now compares a pull request with the branch it targets and classifies the pull request head commit, so a stacked pull request no longer reports the changes of the branch below it.

- `base` defaults to `origin/<base branch>` from the `pull_request` event, and `head` defaults to the event's head commit. Each is used only when the checkout contains it; otherwise the action warns and keeps the previous behavior. Explicit inputs still win.
- The comment names the classified head commit and base commit.
- Findings seen only between the latest release and the base branch move to an "Unreleased changes already on `<base>` (not part of this pull request)" list and no longer count toward the package's findings.

Add the `edited` event, guarded by `github.event.changes.base`, so a retargeted pull request is classified again:

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
jobs:
  classify:
    if: ${{ github.event.action != 'edited' || github.event.changes.base }}
```

## [0.10.0](https://github.com/monochange/actions/releases/tag/v0.10.0) (2026-09-29)

### 💥 Breaking Change

#### Track the monochange CLI 0.15.0 release

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #73](https://github.com/monochange/actions/pull/73) · _Related issues:_ [#71](https://github.com/monochange/actions/issues/71)

Bump the pinned `@monochange/cli` devDependency from 0.14.0 to 0.15.0. The action bundle is versioned independently of the CLI, so consumers that pin an action SHA can be running against a CLI whose interface moved underneath them; this release moves the action's major version in step with the CLI's.

monochange 0.15.0 is a breaking CLI release. `monochange skill` no longer forwards arguments to `npx`, `pnpm dlx`, or `bunx`, and `MONOCHANGE_SKILL_SOURCE` and `MONOCHANGE_SKILL_RUNNER` are removed in favor of `monochange skill read <topic>` and `monochange skill install --dir <dir>`. The change-classification report contract also advanced to `schema_version` `0.3`, adding `decision.pull_request_changes`.

From this release on, a breaking change in monochange produces a breaking change in `monochange/actions`, so downstream pins move major versions together.

Verified locally: the pinned CLI reports 0.15.0, `monochange next` and `step validate` run against this repository's configuration, and the full `pnpm all` suite passes. The committed `dist/` bundle is unchanged because the CLI is a development dependency.

### 🐛 Fixed

- **Track the latest monochange CLI release.** Bump the pinned `@monochange/cli` devDependency from 0.13.0 to 0.14.0. The repository's release automation runs `pnpm exec monochange`, so the pin decides which CLI refreshes the release pull request and validates changesets; this keeps it on the current published release. The committed `dist/` bundle is unchanged because the CLI is a development dependency.
  _Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #71](https://github.com/monochange/actions/pull/71)

## [0.9.4](https://github.com/monochange/actions/releases/tag/v0.9.4) (2026-09-17)

### 🚀 Feature

#### Show whether a breaking change applies to main or the latest release

The change-classification action reads the new `release_impact` decision field and shows it next to the default-branch impact. A package that breaks only against `main` (its latest release never shipped the changed API) renders as `breaking → additive (release)` in the comment table, gets an informational callout naming the package, and appears in the job summary line. The new `release-breaking` output is `true` only when a package breaks against its latest release, so workflow routing can block those pulls without blocking refinements of unreleased APIs.

Reports from monochange versions without `release_impact` render exactly as before.

```yaml
- id: classify
  uses: monochange/actions/change-classification@v0

- run: |
    if [[ "${{ steps.classify.outputs.release-breaking }}" == "true" ]]; then
      echo "A released API broke; a major changeset is required."
    fi
```

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #70](https://github.com/monochange/actions/pull/70)

#### Skip classification on release pull requests and pass labels

The change-classification action reads the pull request's labels (or the new `labels` input) and passes them to `monochange change classify` via `--label`. Configure `[changesets.classification].skip_labels` in `monochange.toml` (default `["release"]`) so the release pull request monochange opens is reported as skipped instead of classified: the command analyzes no packages, the action sets `result: skipped`, deletes any stale classification comment, and the job summary records the skip.

The parser also accepts the classification report's new contract: snake_case keys with `schema_version` as a `major.minor` string emitted by `monochange_classification`.

```yaml
- uses: monochange/actions/change-classification@v0
  with:
    labels: release, automated
```

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #68](https://github.com/monochange/actions/pull/68)

## [0.9.3](https://github.com/monochange/actions/releases/tag/v0.9.3) (2026-09-14)

### 🚀 Feature

#### Release the action bundle with monochange

The repository now manages its own releases with monochange instead of hand-cut tags and releases. Every push to `main` refreshes a release pull request that bumps the tag-versioned package, and merging it creates the version tag, moves the `v0.9` and `v0` floating aliases, and publishes the GitHub release with generated notes.

Consumers keep pinning the same moving aliases:

```yaml
- uses: monochange/actions@v0.9
```

A new `changeset-policy` check requires a `.changeset/*.md` entry when a pull request changes action behavior (TypeScript under `src/` or any `action.yml`). Documentation, tests, and generated output are exempt, and the `release` and `no-changeset-required` labels skip the check.

**Before:** releases were cut by hand, so changes under `src/` shipped with no required release note.

**After:**

```bash
# author a changeset with the CLI instead of writing frontmatter by hand
pnpm exec monochange run change --package actions --bump patch --reason "describe the fix"
```

The release pull request lists the planned version and consumes the pending changesets when it merges.

_Owner:_ [@ifiokjr](https://github.com/ifiokjr) · _Review:_ [PR #63](https://github.com/monochange/actions/pull/63)
