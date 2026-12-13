---
actions: patch
---

# Reduce action subprocess, API, and bundle overhead

Optimize runtime execution and trim unused code across the published GitHub Actions bundle:

- Buffer child process output with `Buffer[]` and `Buffer.concat` in `src/shared/exec.ts` instead of repeated string concatenation.
- Eliminate redundant `git rev-parse`, `git merge-base`, and `octokit.rest.pulls.get` calls in the `merge` and `fail-when` actions, and lazily resolve GitHub context and the `monochange` binary in `ci` only when needed.
- Cache the `gh` CLI environment once per run and short-circuit release-record lookup in `publish-draft-releases`.
- Deduplicate shared `isRecord`, `parseRepository`, and `getOptionalInput` helpers across actions, and remove dead `Summary` and `runMcCommand`/`runMcJsonCommand` exports from the shared runtime.
