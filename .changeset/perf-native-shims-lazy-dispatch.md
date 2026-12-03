---
actions: patch
---

# Replace Actions SDK dependencies with native Node 24 shims, lazy action dispatch, and atomic CLI caching

Replaces the heavy `@actions/github`, `@actions/core`, and `@actions/exec` runtime bundles with zero-dependency native Node 24 implementations (`src/shared/github.ts`, `src/shared/actions-core.ts`, `src/shared/actions-exec.ts`), switches `src/main.ts` to lazy dynamic-`import()` dispatch across all 18 action variants, and enables minification and tree-shaking in `tsdown.config.ts`.

Also caches downloaded `monochange` binaries atomically under `tmpdir()` with `.integrity` verification, exports the verified binary directory onto `PATH` via `core.addPath` for downstream steps, parallelizes independent GitHub API and git calls, and batches `git fetch` and `cherry-pick` operations in `merge`.
