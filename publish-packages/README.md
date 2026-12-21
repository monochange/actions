# publish-packages action

Runs the `publish-packages` monochange GitHub Action variant.

The action first inspects the release record. When no release record exists it fails if `fail-if-missing` is true; otherwise it skips cleanly with `result: skipped`, `has-release-record: false`, `json: null`, and a summary. Malformed or unsupported records and other CLI failures fail the action.

## Inputs

| Input               | Required | Default                           | Description                                                                                                                                                         |
| ------------------- | -------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup-monochange`  | no       | `true`                            | How to resolve monochange                                                                                                                                           |
| `working-directory` | no       | `.`                               | Working directory to run monochange in                                                                                                                              |
| `ref`               | no       | `HEAD`                            | Git ref retained for future use. Until the CLI supports `--from`, both the release-record check and publish-packages use `HEAD`; a non-`HEAD` value emits a warning |
| `format`            | no       | `json`                            | Forwarded to `publish-packages` as `--format`                                                                                                                       |
| `dry-run`           | no       | `false`                           | Preview without mutating                                                                                                                                            |
| `output`            | no       | `.monochange/publish-result.json` | Forwarded to `publish-packages` as `--output`                                                                                                                       |
| `resume`            | no       | —                                 | Forwarded to `publish-packages` as `--resume`                                                                                                                       |
| `all`               | no       | `false`                           | Pass `--all` to `publish-packages`                                                                                                                                  |
| `stream-output`     | no       | `false`                           | Pass `--stream-output` to `monochange step publish-packages` so package-manager output streams while still being captured in the publish report                     |
| `fail-if-missing`   | no       | `false`                           | Fail when no release record is present. When false, a missing release record skips cleanly with the outputs set                                                     |
| `package`           | no       | —                                 | Forwarded to `publish-packages` as `--package`                                                                                                                      |
| `group`             | no       | —                                 | Forwarded to `publish-packages` as `--group`                                                                                                                        |
| `ecosystem`         | no       | —                                 | Forwarded to `publish-packages` as `--ecosystem`                                                                                                                    |

`ref` is not applied yet. The monochange CLI does not support `--from` for `publish-packages`, so both the release-record check and `publish-packages` use `HEAD`. Setting `ref` to anything other than `HEAD` emits a warning; once the CLI supports `--from`, `ref` will be forwarded to both commands.

The `id` input was removed because the CLI has no matching flag; use `package` or `group` instead.

## Outputs

| Output               | Description                                  |
| -------------------- | -------------------------------------------- |
| `result`             | `success`, `skipped`, `dry-run`, or `failed` |
| `json`               | Parsed publish result JSON                   |
| `summary`            | Text summary from the CLI                    |
| `has-release-record` | Whether a release record exists              |
| `output-path`        | Path to the publish result artifact          |
