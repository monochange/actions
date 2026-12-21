# changeset-policy action

Run `monochange step affected-packages` to verify changeset policy for the current pull request.

When `comment-on-failure` is enabled, the action posts the `comment` field returned by
`monochange step affected-packages`. Repeated failures with the same comment body do not produce duplicate
updates. When the failure message changes, the previous failure is preserved in a
collapsed `<details>` section. Once the PR passes or is skipped, the action updates
the existing comment with a ✅ checkmark and preserves the previous failure history
a collapsed section.

Commenting needs the `pull-requests: write` scope. With only `issues: write` the API returns
`403 Resource not accessible by integration` and the action emits a warning instead of the comment.

```yaml
name: changeset policy

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  changeset-policy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 0

      - id: changed
        uses: tj-actions/changed-files@v46
        with:
          separator: ','

      - uses: monochange/actions/changeset-policy@v0
        with:
          changed-paths: ${{ steps.changed.outputs.all_changed_files }}
          comment-on-failure: true
```

## API classification bump alignment

Set `from` to a base git ref (for example `origin/main`) to let monochange compute changed
packages from git history instead of an explicit path list. This additionally enables the
API classification bump alignment gate: when the changesets attached to the pull request
understate the bump that `monochange change classify` derives from API findings, the policy
fails with the offending package and both bumps in the summary. Changesets that declare a
higher bump than classification recommends only produce a warning, and changesets with
`bump: none` or an explicit target version are skipped by the alignment check.

`from` requires a full-history checkout (`fetch-depth: 0`) so the base ref resolves, and it
takes priority over `changed-paths`.

```yaml
- uses: actions/checkout@v6
  with:
    fetch-depth: 0

- uses: monochange/actions/changeset-policy@v0
  with:
    from: origin/main
    comment-on-failure: true
```

## Inputs

| Input                | Required | Default                    | Description                                                                                            |
| -------------------- | -------- | -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `setup-monochange`   | no       | `true`                     | How to resolve monochange                                                                              |
| `github-token`       | no       | `${{ github.token }}`      | GitHub token for PR comments                                                                           |
| `repository`         | no       | `${{ github.repository }}` | Target repository in `owner/repo` format                                                               |
| `changed-paths`      | no       | —                          | Comma-separated changed paths                                                                          |
| `from`               | no       | —                          | Base git ref to compare against; enables API classification bump alignment and ignores `changed-paths` |
| `labels`             | no       | —                          | Comma-separated labels on the pull request, forwarded to monochange as `--label`                       |
| `skip-labels`        | no       | —                          | Comma-separated labels that skip changeset requirements locally when any `labels` entry matches        |
| `comment-on-failure` | no       | `true`                     | Post/update PR comment on failure                                                                      |
| `dry-run`            | no       | `false`                    | Validate without posting or failing                                                                    |
| `debug`              | no       | `false`                    | Enable extra debug logging                                                                             |

If any label in `labels` is also in `skip-labels`, the action sets `result` to `skipped` with a summary naming the matched labels and does not run monochange. Otherwise only `labels` are forwarded as `--label`; skip labels configured in `[changesets.affected].skip_labels` continue to apply inside monochange.

## Outputs

| Output    | Description                                                    |
| --------- | -------------------------------------------------------------- |
| `result`  | `success`, `skipped`, `dry-run`, or `failed`                   |
| `json`    | Raw JSON from `monochange step affected-packages`              |
| `summary` | Text summary                                                   |
| `comment` | Markdown comment body from `monochange step affected-packages` |
