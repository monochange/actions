# change-classification action

Run `monochange change classify` once and publish the same evidence as action outputs, a job summary, and one updatable pull request comment.

The action compares the pull request head with the branch it targets (`origin/<base branch>`). The report names the classified head and base commits so reviewers can check that it reflects the latest push or retargeting.

The package table uses `decision.proposed_changeset_bump` when available and falls back to the legacy package recommendation. The findings column counts breaking, minor, and patch evidence from the net pull request comparison up to that package's proposed bump. The Impact column keeps the default-branch and release-relative verdicts visible. For example, removing an API that the latest release never shipped can yield a major finding against the base branch and a minor proposal for the package. The major finding appears under findings above the proposed bump. Release-only evidence explains the accumulated release floor, and source-delta, working-tree, and unqualified findings appear as diagnostics when they have no net pull request comparison. Expand a package to see the findings, rule IDs, source locations, confidence, and comparison membership.

### Breaking changeset reconciliation

When the CLI report includes `breaking_changes`, the action surfaces each package's declared bump, status, and cited finding and rule IDs. A `missing` or `understated` declaration calls for an explanation and review. Add or update a dedicated breaking changeset with consumer migration instructions. If an exception applies, cite the specific evidence and obtain review from an authorized maintainer for the classified pull request head. Record any analyzer false positive with steps to reproduce it. A `review` status flags the package for review, and a `matched` status records the CLI's reconciliation result.

Classification still returns `success` for these results. Authorization and enforcement belong to the repository's review and policy workflows.

Legacy CLI reports omit `breaking_changes`. The report says that alignment is unverified and offers advisory guidance when net breaking evidence supports the package decision to create or update a major changeset. Check for the field in the raw `json` output to distinguish an unavailable reconciliation from an explicit empty array.

```yaml
name: change classification

on:
  pull_request:
    # `edited` re-classifies a pull request whose base branch changed, such as
    # a stacked pull request retargeted after its parent merged.
    types: [opened, synchronize, reopened, edited]

permissions:
  contents: read
  pull-requests: write

jobs:
  classify:
    if: ${{ github.event.action != 'edited' || github.event.changes.base }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 0
          ref: ${{ github.event.pull_request.head.sha }}

      - id: classify
        uses: monochange/actions/change-classification@v0
        with:
          dependency-propagation: public

      - run: echo "Proposed bump is ${{ steps.classify.outputs.recommendation }}"
```

`fetch-depth: 0` is required so monochange can resolve the default branch, merge base, and release tags. Checking out the pull request head SHA avoids classifying GitHub’s synthetic test-merge commit as authored source history.

Comments are advisory. Creating or updating the pull request comment needs the `pull-requests: write` scope: with only `issues: write` the API returns `403 Resource not accessible by integration`, and the action emits a warning while the JSON output and job summary remain available. A fork pull request receives a read-only token, which produces the same warning.

## Inputs

| Input                    | Required | Default                    | Description                                                                     |
| ------------------------ | -------- | -------------------------- | ------------------------------------------------------------------------------- |
| `setup-monochange`       | no       | `true`                     | Resolve monochange automatically, require it on `PATH`, or run a custom command |
| `github-token`           | no       | `${{ github.token }}`      | Token for pull request comments                                                 |
| `repository`             | no       | `${{ github.repository }}` | Repository in `owner/repo` format                                               |
| `pull-request`           | no       | event PR                   | Explicit pull request number                                                    |
| `working-directory`      | no       | `.`                        | Directory containing `monochange.toml`                                          |
| `base`                   | no       | PR base branch             | Base ref; defaults to `origin/<base branch>` of the pull request, else auto     |
| `head`                   | no       | PR head commit             | Candidate ref; defaults to the pull request head commit, else `HEAD`            |
| `release`                | no       | auto                       | Release ref override                                                            |
| `packages`               | no       | affected packages          | Comma- or newline-separated package ids or names                                |
| `detection-level`        | no       | `signature`                | `basic`, `signature`, or `semantic`                                             |
| `dependency-propagation` | no       | `public`                   | `none` or `public`                                                              |
| `include-unchanged`      | no       | `false`                    | Include unchanged packages                                                      |
| `post-comment`           | no       | `true`                     | Upsert the PR comment                                                           |

## Outputs

| Output                 | Description                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `result`               | `success` after classification, or `skipped` when excluded by label                                                                                          |
| `json`                 | Versioned JSON contract from monochange                                                                                                                      |
| `markdown`             | Rendered report used for the summary and comment                                                                                                             |
| `recommendation`       | Overall `major`, `minor`, `patch`, or `none` proposal                                                                                                        |
| `release-breaking`     | `true` when a net PR break proposes a major bump and the package breaks against its latest release                                                           |
| `breaking-changes`     | JSON array of CLI entries with `package_id`, `status`, `declared_bump` (string or null), and `finding_ids`. Defaults to `[]` for legacy and skipped reports. |
| `explanation-required` | `true` for a CLI-reported `missing` or `understated` declaration. Defaults to `false` for legacy and skipped reports.                                        |
| `review-required`      | `true` when the package analysis, CLI reconciliation, or legacy advisory guidance calls for review                                                           |
| `summary`              | One-line result                                                                                                                                              |

The action accepts the versioned change-classification JSON contract (with a `schema_version` such as `0.4`). The raw `json` output preserves all CLI fields.
