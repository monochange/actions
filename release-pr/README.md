# release-pr action

Prepare a release from the pending changesets, commit it, and create or update its pull request.

```yaml
- uses: actions/checkout@v5
  with:
    fetch-depth: 0
- uses: monochange/actions/release-pr@v0.1.0
  with:
    github-token: ${{ secrets.GITHUB_TOKEN }}
```

Check out the full history. monochange reads release tags and earlier commits, and it can only update an existing release branch that the checkout fetched.

## How a release is opened

The action runs `monochange step prepare-release`, `commit-release`, and `open-release-request`, and passes `from`, `cohort`, and a refresh to all three. It runs these built-in steps, not the `[cli.release]` command in your `monochange.toml`. Use [`hosted-release`](../hosted-release/README.md) with `release-command` if your release needs that command's own steps.

- **An open frozen cut** only gets a new status banner, unless you refresh it. The action checks for one before it prepares anything.
- **Nothing to release** is a success with `result: skipped`.
- **A frozen cut that is merged but not tagged yet** also gives `result: skipped`, with a warning and an `untagged_cut` object in the `json` output. No pull request is opened. A run with `refresh` or `from` fails instead, because it asks for a new cut.
- **A release that an earlier step prepared** with `monochange step prepare-release` in the same checkout is used as it is. The action finds it through the file that monochange saves for it in `.monochange/local/`, and only commits and opens it. If the checkout changed after that, the action fails and doesn't prepare the release again. A `--dry-run` preview doesn't count as prepared.
- **A cut from an older commit** uses the `monochange.toml` of that commit. The action fails if that file doesn't use `strategy = "cut"` yet.
- **Commits** use your git identity. The action uses `github-actions[bot]` for the parts that neither the git configuration nor `GIT_AUTHOR_*` and `GIT_COMMITTER_*` set. It never changes the git configuration.

A cohort with `strategy = "rolling"` keeps its open pull request when it has nothing left to release. Close that pull request yourself, or run a `monochange.toml` command that contains all three steps, which closes it.

`cohort` optionally selects the release cohort to prepare, commit, and open. The trimmed value must be a lowercase named cohort id (`^[a-z0-9]+(?:[-_][a-z0-9]+)*$`) or `default`, with `all` and `release` reserved. When set, `release-pr` forwards it to every release step as `--cohort <id>` including in dry-run command previews. A repository with cohorts requires it, except for `/refresh` comments, which use the cohort of their pull request. Leave `cohort` empty to preserve the existing arguments and outputs.

Cohort selection requires a cohort-capable monochange CLI that accepts `step open-release-request --cohort`. Numbered comment refreshes require a CLI that accepts `step open-release-request --pull-request <n>`. The action's pinned 0.26.0 CLI predates both `--cohort` and `--pull-request`. `setup-monochange` defaults to `true`, which first uses any `monochange` found on `PATH` and otherwise downloads the pinned CLI with no capability detection. Set `setup-monochange: 'false'` to require a compatible CLI already installed on `PATH`.

On success, `cohort` is the explicit selector or the authoritative cohort returned by the CLI. A CLI response that conflicts with an explicit selector fails the action. Dry-run and failed runs emit an empty `cohort` output.

## Pull request comment refreshes

Authorized `/refresh` (or custom `refresh-command`) comments refresh the triggering pull request from `context.payload.issue.number`, which must be a positive safe integer and is never parsed from comment text. When the resolved monochange CLI advertises `--refresh` and `--pull-request` (and `--cohort` when `cohort` is set), the action forwards `--refresh --pull-request <n>` with any explicit cohort to every release step. Manual non-comment refreshes stay unscoped, and dry-run never runs the mutating commands.

If capability cannot be confirmed or required options are missing, the action fails with upgrade advice instead of falling back to an unscoped refresh. Legacy CLIs whose help advertises `--refresh` without `--cohort` or `--pull-request` keep the unnumbered refresh only when `cohort` is unset, preserving 0.26.0 compatibility. Numbered comment refresh requires an action revision with this behavior; older tags and the pinned 0.26.0 CLI do not support it.

## Inputs

| Input                         | Required | Default    | Description                                                                                                               |
| ----------------------------- | -------- | ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| `setup-monochange`            | no       | `true`     | How to resolve monochange                                                                                                 |
| `format`                      | no       | `json`     | Output format. The outputs that describe the PR need `json`                                                               |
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

| Output                   | Description                                                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `result`                 | `success`, `skipped` when there is nothing to release or a merged cut has no tag yet, `dry-run`, or `failed`                                 |
| `head-branch`            | Release PR head branch                                                                                                                       |
| `base-branch`            | Release PR base branch                                                                                                                       |
| `release-request-number` | PR number. A CLI newer than 0.27.0 reports it for every PR, and an older one only for a frozen cut that was already open                     |
| `release-request-url`    | PR URL. Set together with `release-request-number`                                                                                           |
| `cohort`                 | Explicit selector or authoritative CLI response cohort. Empty when skipped, on dry-run, on failure, or on omission without a response cohort |
| `json`                   | Full JSON metadata                                                                                                                           |

## Example for the backend cohort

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

The action forwards `--cohort backend` to every release step and exposes `cohort` as `backend` when it succeeds.
