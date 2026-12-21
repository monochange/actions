# post-merge-release action

After a release PR merges, detect the release record, create tags, publish the provider release, and optionally publish packages to registries.

```yaml
- uses: monochange/actions/post-merge-release@v0.1.0
  with:
    publish-packages: true
```

## Inputs

| Input              | Required | Default               | Description                                                                                                    |
| ------------------ | -------- | --------------------- | -------------------------------------------------------------------------------------------------------------- |
| `setup-monochange` | no       | `true`                | How to resolve monochange                                                                                      |
| `ref`              | no       | `HEAD`                | Git ref to inspect                                                                                             |
| `target-branch`    | no       | —                     | **Deprecated and ignored.** `release-record` and `tag-release` do not accept a target branch; setting it warns |
| `base-branch`      | no       | —                     | Default branch override for `sync-release` and `open-next-cut`                                                 |
| `github-token`     | no       | `${{ github.token }}` | Token passed to `monochange` as `GITHUB_TOKEN`                                                                 |
| `publish-packages` | no       | `false`               | Run `monochange step publish-packages` after publishing the provider release                                   |
| `package`          | no       | —                     | Forwarded to `publish-packages` as `--package`                                                                 |
| `group`            | no       | —                     | Forwarded to `publish-packages` as `--group`                                                                   |
| `ecosystem`        | no       | —                     | Forwarded to `publish-packages` as `--ecosystem`                                                               |
| `resume`           | no       | —                     | Forwarded to `publish-packages` as `--resume`                                                                  |
| `all`              | no       | `false`               | Forward `--all` to `publish-packages`                                                                          |
| `stream-output`    | no       | `false`               | Forward `--stream-output` to `publish-packages`                                                                |
| `output`           | no       | —                     | Forwarded to `publish-packages` as `--output`                                                                  |
| `sync-release`     | no       | `false`               | Run `open-sync-request` from the default branch after publishing succeeds                                      |
| `open-next-cut`    | no       | `false`               | Open the next sticky cut PR from the default branch after publishing succeeds                                  |
| `dry-run`          | no       | `false`               | Show without tagging or publishing                                                                             |
| `debug`            | no       | `false`               | Enable extra debug logging                                                                                     |

## Outputs

| Output               | Description                                                               |
| -------------------- | ------------------------------------------------------------------------- |
| `result`             | `success`, `skipped`, `dry-run`, or `failed`                              |
| `tagged`             | Whether tags were created                                                 |
| `release-published`  | Whether the provider release was published                                |
| `packages-published` | Whether packages were published; false unless `publish-packages` succeeds |
| `published`          | Deprecated alias of `release-published`. Use `release-published` instead  |
| `json`               | Release record JSON                                                       |
