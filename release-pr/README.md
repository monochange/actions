# release-pr action

Create or update the release pull request using monochange.

```yaml
uses: monochange/actions/release-pr@v0.1.0
```

`cohort` optionally selects one prepared release cohort. The trimmed value must be a lowercase named cohort id (`^[a-z0-9]+(?:[-_][a-z0-9]+)*$`) or `default`; `all` and `release` are reserved. When set, `release-pr` forwards it to `monochange step open-release-request` as `--cohort <id>` (including dry-run command previews). Leave `cohort` empty to preserve the existing arguments and outputs.

Cohort selection requires a cohort-capable monochange CLI that accepts `step open-release-request --cohort`; the action's pinned 0.26.0 CLI does not. Provide one through `setup-monochange`, and prepare the matching cohort in `monochange.toml`.

On success, `cohort` is the explicit selector or the authoritative cohort returned by the CLI. A CLI response that conflicts with an explicit selector fails the action; dry-run and failed runs emit an empty `cohort` output.

## Inputs

| Input                         | Required | Default    | Description                                                                                                            |
| ----------------------------- | -------- | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| `setup-monochange`            | no       | `true`     | How to resolve monochange                                                                                              |
| `format`                      | no       | `json`     | Output format                                                                                                          |
| `dry-run`                     | no       | `false`    | Show without creating                                                                                                  |
| `github-token`                | no       | —          | GitHub token for PR creation                                                                                           |
| `working-directory`           | no       | `.`        | Working directory                                                                                                      |
| `refresh`                     | no       | `false`    | Force re-cutting an open sticky cut PR from the latest green base commit                                               |
| `banner-only`                 | no       | `false`    | Update only the behind-main status banner on an open cut PR                                                            |
| `from`                        | no       | —          | Optional base git ref or commit SHA to cut from                                                                        |
| `cohort`                      | no       | —          | Optional cohort selector (lowercase named id or `default`) forwarded as `--cohort <id>`; requires a cohort-capable CLI |
| `refresh-command`             | no       | `/refresh` | Pull request comment command that authorizes re-cutting an open cut PR                                                 |
| `minimum-reviewer-permission` | no       | `maintain` | Minimum permission for `/refresh` comments (`admin`, `maintain`, `write`, `push`)                                      |
| `debug`                       | no       | `false`    | Enable extra debug logging                                                                                             |

## Outputs

| Output                   | Description                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `result`                 | `success`, `dry-run`, or `failed`                                                                                     |
| `head-branch`            | Release PR head branch                                                                                                |
| `base-branch`            | Release PR base branch                                                                                                |
| `release-request-number` | PR number                                                                                                             |
| `release-request-url`    | PR URL                                                                                                                |
| `cohort`                 | Explicit selector or authoritative CLI response cohort; empty on dry-run, failure, or when omitted without a response |
| `json`                   | Full JSON metadata                                                                                                    |

## Example: select the prepared backend cohort

With a matching prepared cohort in `monochange.toml`:

```toml
[cohort.backend]
members = ["server"]
```

Run `release-pr` with a cohort-capable CLI on `PATH` (the custom `setup-monochange` command is used directly; `true` would only resolve an existing cohort-capable CLI or download the pinned 0.26.0 CLI):

```yaml
- uses: monochange/actions/release-pr@v0.4.0
  with:
    github-token: ${{ secrets.GITHUB_TOKEN }}
    setup-monochange: monochange # cohort-capable monochange on PATH
    cohort: backend
```

The action forwards `--cohort backend` to `monochange step open-release-request` and exposes `cohort: backend` when it succeeds.
