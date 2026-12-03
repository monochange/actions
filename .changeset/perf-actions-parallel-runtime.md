---
actions: patch
---

Speed up `publish-draft-releases`, `post-merge-release`, and `ci` verify runtime:

- Parse `.monochange/releases/*.json` in-process in `publish-draft-releases` instead of spawning `jq`, and publish related draft releases concurrently.
- Reuse a single detached git worktree across `sync-release` and `open-next-cut` in `post-merge-release`.
- Run pending `monochange ci verify` checks concurrently instead of sequentially.
