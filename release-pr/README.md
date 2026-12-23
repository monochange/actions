# release-pr action

Create or update the release pull request using monochange.

```yaml
uses: monochange/actions/release-pr@v0.1.0
```

`cohort` optionally selects one prepared release cohort. The trimmed value must be a lowercase named cohort id (`^[a-z0-9]+(?:[-_][a-z0-9]+)*$`) or `default`, with `all` and `release` reserved. When set, `release-pr` forwards it to `monochange step open-release-request` as `--cohort <id>` including in dry-run command previews. Leave `cohort` empty to preserve the existing arguments and outputs.

Cohort selection requires a cohort-capable monochange CLI that accepts `step open-release-request --cohort`. Numbered comment refreshes require a CLI that accepts `step open-release-request --pull-request <n>`. The action's pinned 0.26.0 CLI predates both `--cohort` and `--pull-request`. `setup-monochange` defaults to `true`, which first uses any `monochange` found on `PATH` and otherwise downloads the pinned CLI with no capability detection. Set `setup-monochange: 'false'` to require a compatible CLI already installed on `PATH`.

On success, `cohort` is the explicit selector or the authoritative cohort returned by the CLI. A CLI response that conflicts with an explicit selector fails the action. Dry-run and failed runs emit an empty `cohort` output.

## Pull request comment refreshes

Authorized `/refresh` (or custom `refresh-command`) comments refresh the triggering pull request from `context.payload.issue.number`, which must be a positive safe integer and is never parsed from comment text. When the resolved monochange CLI advertises `--refresh` and `--pull-request` (and `--cohort` when `cohort` is set), the action forwards `--refresh --pull-request <n>` with any explicit cohort. Manual non-comment refreshes stay unscoped, and dry-run never runs the mutating command.

If capability cannot be confirmed or required options are missing, the action fails with upgrade advice instead of falling back to an unscoped refresh. Legacy CLIs whose help advertises `--refresh` without `--cohort` or `--pull-request` keep the unnumbered refresh only when `cohort` is unset, preserving 0.26.0 compatibility. Numbered comment refresh requires an action revision with this behavior; older tags and the pinned 0.26.0 CLI do not support it.

## Inputs

| Input                         | Required | Default    | Description                                                                                                               |
| ----------------------------- | -------- | ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| `setup-monochange`            | no       | `true`     | How to resolve monochange                                                                                                 |
| `format`                      | no       | `json`     | Output format                                                                                                             |
| `dry-run`                     | no       | `false`    | Show without creating                                                                                                     |
| `github-token`                | no       | —          | GitHub token for PR creation                                                                                              |
| `working-directory`           | no       | `.`        | Working directory                                                                                                         |
| `refresh`                     | no       | `false`    | Force re-cutting an open sticky cut PR from the latest green base commit                                                  |
| `banner-only`                 | no       | `false`    | Update only the behind-main status banner on an open cut PR                                                               |
| `from`                        | no       | —          | Optional base git ref or commit SHA to cut from                                                                           |
| `cohort`                      | no       | —          | Optional cohort selector (lowercase named id or `default`) forwarded as `--cohort <id>` and requires a cohort-capable CLI |
| `refresh-command`             | no       | `/refresh` | Pull request comment command that authorizes re-cutting an open cut PR                                                    |
| `minimum-reviewer-permission` | no       | `maintain` | Minimum permission for `/refresh` comments (`admin`, `maintain`, `write`, `push`)                                         |
| `debug`                       | no       | `false`    | Enable extra debug logging                                                                                                |

## Outputs

| Output                   | Description                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `result`                 | `success`, `dry-run`, or `failed`                                                                                        |
| `head-branch`            | Release PR head branch                                                                                                   |
| `base-branch`            | Release PR base branch                                                                                                   |
| `release-request-number` | PR number                                                                                                                |
| `release-request-url`    | PR URL                                                                                                                   |
| `cohort`                 | Explicit selector or authoritative CLI response cohort. Empty on dry-run, failure, or omission without a response cohort |
| `json`                   | Full JSON metadata                                                                                                       |

## Example for the prepared backend cohort

The `monochange.toml` snippet below only configures membership for the `backend` cohort. It does not prepare the release. Prepare the matching `backend` cohort with your monochange workflow first.

```toml
[cohort.backend]
members = ["server"]
```

Replace `REPLACE_WITH_COHORT_CAPABLE_COMMIT_SHA` with the full commit SHA of a cohort-capable `release-pr` commit. No published tag is assumed to include the cohort input yet. The example sets `setup-monochange: 'false'` to require a compatible CLI already installed on `PATH`.

```yaml
- uses: monochange/actions/release-pr@REPLACE_WITH_COHORT_CAPABLE_COMMIT_SHA
  with:
    github-token: ${{ secrets.GITHUB_TOKEN }}
    setup-monochange: 'false'
    cohort: backend
```

The action forwards `--cohort backend` to `monochange step open-release-request` and exposes `cohort` as `backend` when it succeeds.
