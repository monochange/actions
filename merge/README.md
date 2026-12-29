# monochange merge action

This directory exposes the merge action at:

```yaml
uses: monochange/actions/merge@v0.1.0
```

It uses the shared runtime bundled at `../dist/index.mjs` and fast-forwards the target branch to the checked PR head. Rebase or cherry-pick preparation updates the PR branch and returns `result: updated` with `merged: false`. Wait for fresh checks on that commit and run the action again to merge.

`merge-method` defaults to `fast-forward` and accepts `fast-forward` or `cherry-pick`. `fast-forward` preserves the checked PR head SHA and rebases a divergent PR head when `update-branch-on-failure` is enabled. For a divergent PR, `cherry-pick` replays its commits onto the base with `git cherry-pick -x`, pushes the prepared commit back to the PR branch, and stops with `result: updated` for fresh checks; a later run fast-forwards that checked commit to the base.

Pass optional `cohort` (a lowercase named cohort id or `default`) to select and validate exactly one release PR belonging to that cohort across all open PR pages using authoritative rolling (`monochange:cohort-meta`), frozen cut (`monochange:cut-meta`), or matching combined cohort+cut PR markers and exact branch/base matching. Leave `cohort` empty for legacy literal-prefix selection across all open PR pages: unmarked legacy PRs (including non-slash prefixes such as `release-`) continue to work with an empty `cohort` output, while marked PRs emit their identified `cohort`.

See the repository root [`README.md`](../README.md) for:

- usage patterns
- permissions and token setup
- input and output reference
- `/fast-forward` comment-trigger guidance
- the ready-to-copy workflow example at [`../.github/workflows/release-pr-merge.yml`](../.github/workflows/release-pr-merge.yml)
- local development and publishing notes
