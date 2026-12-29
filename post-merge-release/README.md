# post-merge-release action

After a release PR merges, detect the release record, create tags, publish the provider release, and optionally publish packages to registries.

```yaml
- uses: monochange/actions/post-merge-release@v0.1.0
  with:
    publish-packages: true
```

## Inputs

| Input              | Required | Default               | Description                                                                                                                                                |
| ------------------ | -------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup-monochange` | no       | `true`                | How to resolve monochange                                                                                                                                  |
| `ref`              | no       | `HEAD`                | Git ref used for `release-record`, `tag-release`, `publish-release`, and opt-in `publish-packages`; non-`HEAD` refs are forwarded as `--from`/`--from-ref` |
| `cohort`           | no       | —                     | Optional cohort filter; a nonempty value skips tagging and publishing unless the inspected release record cohort matches (`default` when omitted)          |
| `target-branch`    | no       | —                     | **Deprecated and ignored.** `release-record` and `tag-release` do not accept a target branch; setting it warns                                             |
| `base-branch`      | no       | —                     | Default branch override for `sync-release` and `open-next-cut`                                                                                             |
| `github-token`     | no       | `${{ github.token }}` | Token passed to `monochange` as `GITHUB_TOKEN`                                                                                                             |
| `publish-packages` | no       | `false`               | Run `monochange step publish-packages` after publishing the provider release                                                                               |
| `package`          | no       | —                     | Forwarded to `publish-packages` as `--package`                                                                                                             |
| `group`            | no       | —                     | Forwarded to `publish-packages` as `--group`                                                                                                               |
| `ecosystem`        | no       | —                     | Forwarded to `publish-packages` as `--ecosystem`                                                                                                           |
| `resume`           | no       | —                     | Forwarded to `publish-packages` as `--resume`                                                                                                              |
| `all`              | no       | `false`               | Forward `--all` to `publish-packages`                                                                                                                      |
| `stream-output`    | no       | `false`               | Forward `--stream-output` to `publish-packages`                                                                                                            |
| `output`           | no       | —                     | Forwarded to `publish-packages` as `--output`                                                                                                              |
| `format`           | no       | `json`                | Forwarded to `publish-packages` as `--format`                                                                                                              |
| `sync-release`     | no       | `false`               | Run `open-sync-request` from the default branch after publishing succeeds                                                                                  |
| `open-next-cut`    | no       | `false`               | Prepare, commit, and open the next release PR from the default branch after publishing succeeds                                                            |
| `dry-run`          | no       | `false`               | Show without tagging or publishing                                                                                                                         |
| `debug`            | no       | `false`               | Enable extra debug logging                                                                                                                                 |

`post-merge-release` passes `ref` to `release-record` and `tag-release` as `--from`. When `ref` is not `HEAD`, it also passes `--from-ref <ref>` to `publish-release` and `--from <ref>` to `publish-packages` when `publish-packages` is enabled; `HEAD` keeps the original invocations unchanged. Before tagging or publishing with `publish-packages: true` and a non-`HEAD` ref, the action checks that the CLI exposes `publish-packages --from` and `publish-release --from-ref` in `--help` and that `git` resolves `ref` to the same commit as checkout `HEAD`. Unsupported CLIs or mismatched checkouts fail safely with upgrade/checkout guidance before any tagging or provider publishing, never falling back to `HEAD`. Missing records and synced bookkeeping records still skip before this preflight. Dry-run logs the exact non-`HEAD` commands without running preflight or mutating anything.

## Opening the next cut

With `open-next-cut: true`, the action runs `monochange step prepare-release`, `commit-release`, and `open-release-request` in a temporary worktree of the default branch, the same way as [`release-pr`](../release-pr/README.md). It passes the cohort of the release that it just published, and leaves out `--cohort` if the release has none and the CLI doesn't support cohorts.

An open frozen cut only gets a new status banner. Nothing left to release is a success. If another cut is merged but not tagged yet, the action opens nothing and warns. Any other failure is a warning, not a failed run, because the release is already published. Commits use your git identity, or `github-actions[bot]` if the runner has none.

## Cohort filtering and deployment outputs

`cohort` is an optional filter applied to the inspected release record. Named cohort IDs must match `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`; `default` is allowed as a filter for older records that omit a cohort, while `default`, `all`, and `release` are reserved in a record. When the input is nonempty, the action skips before any preflight, tagging, or publishing command unless the record's cohort matches. The input only filters; the `cohort` output always comes from the inspected record, never from the supplied input. Non-object records, malformed cohort values or filters, and malformed tagged target metadata fail before side effects.

On success, `cohort` is the inspected release cohort (`default` when omitted) and `tags` is the JSON map of tagged release target ids to tag names, omitting untagged targets. Skipped, dry-run, and failed runs emit an empty `cohort` and `{}` for `tags`, so downstream deployment jobs should gate on `result == 'success'` as well as the cohort value:

```yaml
- id: release
  uses: monochange/actions/post-merge-release@v0.1.0
  with:
    publish-packages: true
    cohort: web

- name: deploy web cohort
  if: steps.release.outputs.result == 'success' && steps.release.outputs.cohort == 'web'
  env:
    RELEASE_TAGS: ${{ steps.release.outputs.tags }}
  run: ./scripts/deploy-web.sh "$RELEASE_TAGS"
```

## Outputs

| Output               | Description                                                                 |
| -------------------- | --------------------------------------------------------------------------- |
| `result`             | `success`, `skipped`, `dry-run`, or `failed`                                |
| `cohort`             | Inspected release cohort, or `default` when omitted; empty unless `success` |
| `tags`               | JSON map of tagged release target ids to tag names; `{}` unless `success`   |
| `tagged`             | Whether tags were created                                                   |
| `release-published`  | Whether the provider release was published                                  |
| `packages-published` | Whether packages were published; false unless `publish-packages` succeeds   |
| `published`          | Deprecated alias of `release-published`. Use `release-published` instead    |
| `json`               | Release record JSON                                                         |
