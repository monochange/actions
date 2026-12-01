# `monochange/actions/ci`

Run the [`monochange ci`](https://monochange.github.io/monochange/guide/configuration/#ci-gatekeeper) gatekeeper from GitHub Actions. The action is a thin wrapper: job rules live in your `monochange.toml` under `[ci.jobs.*]`, and the CLI owns git diffing, provider calls, memory, learned rules, and verification.

One `mode: decide` call evaluates every configured job, so a single gate job can drive any number of downstream jobs.

> [!IMPORTANT]
> The pinned monochange CLI must include `monochange ci`. That command was released after [monochange#867](https://github.com/monochange/monochange/pull/867). Re-pin the action after upgrading to a CLI release that contains it.

## Modes

| Mode     | What it does                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------ |
| `decide` | Default. Runs `monochange ci decide --format github-outputs --on-error <on-error>` and republishes its outputs.    |
| `verify` | Calls `monochange ci verify` for every gated workflow job in `needs`, recording the outcome in CI memory.          |
| `check`  | Runs `monochange ci check --workflow <path>` to validate `[ci]` configuration and workflow `decisions` references. |

## Configure jobs in `monochange.toml`

The workflow job id is the `[ci.jobs.<id>]` id. Use lowercase kebab-case.

```toml
[ci]
provider = "graph" # graph | opencode-go | openrouter | cloudflare | jev | openai-compatible
model = "deepseek-v4.1"
ai_can_skip = false
max_skips_on_main = 5
unconditional_events = ["schedule", "workflow_dispatch"]
unconditional_branches = ["release/*", "monochange/release/*", "refs/tags/v*"]
unconditional_paths = ["Cargo.lock", "rust-toolchain.toml", ".github/workflows/**"]
ignore_paths = ["**/*.md"]

[ci.jobs.test-windows]
packages = ["app"] # root packages the job builds; globs are allowed
paths = ["crates/windows/**"] # extra non-package inputs
always = false

[ci.jobs.docs]
paths = ["docs/**"]
default = "skip"
```

See the [configuration guide](https://monochange.github.io/monochange/guide/configuration/#ci-gatekeeper) for the full rule semantics, including dependency propagation, learned rules, and unowned changes.

## Complete workflow

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

jobs:
  gate:
    runs-on: ubuntu-latest
    outputs:
      decisions: ${{ steps.decide.outputs.decisions }}
      run-all: ${{ steps.decide.outputs.run-all }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: Restore CI memory
        uses: actions/cache/restore@v4
        with:
          path: .monochange/ci-memory.json
          key: monochange-ci-memory-verified-${{ github.run_id }}-${{ github.run_attempt }}
          restore-keys: |
            monochange-ci-memory-verified-
            monochange-ci-memory-
      - name: Decide which jobs run
        id: decide
        uses: monochange/actions/ci@v0
        with:
          mode: decide
          provider: opencode-go
          api-key: ${{ secrets.OPENCODE_GO_API_KEY }}
          on-error: run-all
          auth-token: ${{ secrets.MONOCHANGE_CI_TOKEN }}
          require-auth: 'false'
      - name: Save gate CI memory
        if: github.event_name == 'push' && github.ref == 'refs/heads/main'
        uses: actions/cache/save@v4
        with:
          path: .monochange/ci-memory.json
          key: monochange-ci-memory-gate-${{ github.run_id }}-${{ github.run_attempt }}

  test-windows:
    needs: gate
    if: >-
      !cancelled()
      && (needs.gate.result != 'success' || needs.gate.outputs.run-all == 'true' || fromJSON(needs.gate.outputs.decisions)['test-windows'])
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - run: cargo test -p app

  docs:
    needs: gate
    if: >-
      !cancelled()
      && needs.gate.result == 'success'
      && fromJSON(needs.gate.outputs.decisions)['docs']
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pnpm docs:build

  ci-config:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Check CI wiring
        uses: monochange/actions/ci@v0
        with:
          mode: check
          workflow: .github/workflows/ci.yml

  ci-verify:
    if: >-
      always()
      && github.event_name == 'push'
      && github.ref == 'refs/heads/main'
      && needs.gate.result == 'success'
    needs: [gate, test-windows, docs]
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: Restore gate CI memory
        uses: actions/cache/restore@v4
        with:
          path: .monochange/ci-memory.json
          key: monochange-ci-memory-gate-${{ github.run_id }}-${{ github.run_attempt }}
          restore-keys: |
            monochange-ci-memory-gate-${{ github.run_id }}-
            monochange-ci-memory-verified-
            monochange-ci-memory-
      - name: Verify gated jobs
        uses: monochange/actions/ci@v0
        with:
          mode: verify
          needs: ${{ toJSON(needs) }}
          decisions: ${{ needs.gate.outputs.decisions }}
          auth-token: ${{ secrets.MONOCHANGE_CI_TOKEN }}
      - name: Save CI memory
        if: always()
        uses: actions/cache/save@v4
        with:
          path: .monochange/ci-memory.json
          key: monochange-ci-memory-verified-${{ github.run_id }}-${{ github.run_attempt }}
```

Notes:

- `fetch-depth: 0` gives the gate the history it needs to diff `HEAD^1` or `github.event.before` against `HEAD`.
- On pushes to the default branch, `gate` saves its ledger snapshot under `monochange-ci-memory-gate-${{ github.run_id }}-${{ github.run_attempt }}` and `ci-verify` restores that exact snapshot (falling back to `monochange-ci-memory-gate-${{ github.run_id }}-` on partial re-runs and `monochange-ci-memory-verified-` otherwise) so `verify` sees the commit's `would_run` records. `ci-verify` then saves the updated ledger under `monochange-ci-memory-verified-${{ github.run_id }}-${{ github.run_attempt }}`, which future `gate` runs restore via `monochange-ci-memory-verified-`. The trailing `monochange-ci-memory-` fallback in `restore-keys` is there only for upgrading from earlier `monochange-ci-memory-<run_id>` snapshots and only matters until the first `verified` snapshot exists (`actions/cache` evaluates `restore-keys` in order, so once a `verified` snapshot exists a `gate` snapshot cannot win over it). Separate `gate`/`verified` prefixes plus `run_id` and `run_attempt` prevent immutable cache-key collisions, and PR runs read memory without ever writing the cache.
- The workflow job ids (`test-windows`, `docs`) must match the `[ci.jobs.*]` ids. The gate job itself uses a different id so `verify` ignores it.
- `ci check` validates that every configured job is referenced by a scanned workflow and that every referenced id is configured. Pass each workflow that contains gated jobs.

## Gate downstream jobs

`decide` outputs:

- `decisions`: JSON object mapping every evaluated job id to `true` or `false`, passed through verbatim from the CLI.
- `affected-packages`: JSON array of affected package ids.
- `run-all`: `true` only for whole-run triggers (such as `[ci.run_everything]`), or when the action itself fails open with `on-error: run-all`.

Gate each downstream job with the `if:` expression matching its effective `default`:

- `default = "run"` (and `always = true`) jobs — fail open when the gate fails:

```yaml
if: >-
  !cancelled()
  && (needs.gate.result != 'success' || needs.gate.outputs.run-all == 'true' || fromJSON(needs.gate.outputs.decisions)['test-windows'])
```

- `default = "skip"` jobs — stay skipped when the gate fails:

```yaml
if: >-
  !cancelled()
  && needs.gate.result == 'success'
  && fromJSON(needs.gate.outputs.decisions)['docs']
```

Include `!cancelled()` because GitHub implicitly wraps job `if:` expressions without a status-check function in `success() && (...)`.

Do not rely on `decisions['test-windows']` alone when `on-error: run-all` is set. If the CLI fails after loading `monochange.toml`, it exits `0` with `run-all=false`, `default = "run"` jobs set to `true`, and `default = "skip"` jobs set to `false` (while forwarding its error annotation and fallback notice). If the CLI cannot run at all (spawn failure, unloadable `monochange.toml`, or unparsable output), the action fails open with `run-all=true` and `decisions={}` so `default = "run"` jobs still run and `default = "skip"` jobs stay skipped. GitHub treats a skipped required check as passing, so the `needs.gate.result != 'success'` and `run-all` clauses keep a broken gate from silently skipping required tests.

With `on-error: fail`, a decide failure fails the gate step instead.

## Diff defaults

`decide` derives its base ref from the GitHub context unless you set `base`:

- `pull_request`: `HEAD^1`. The default `actions/checkout` checks out GitHub's merge commit, whose first parent is the base.
- `push`: `github.event.before`, unless it is the all-zero deletion marker.
- Everything else: `origin/<default branch>`.

`head` defaults to `HEAD`. Set `base`/`head` explicitly to compare other refs.

## Verify semantics

`verify` takes the gate's `decisions` output and the workflow's `needs` map:

```yaml
with:
  mode: verify
  needs: ${{ toJSON(needs) }}
  decisions: ${{ needs.gate.outputs.decisions }}
```

For every `needs` entry whose id appears in `decisions`, it calls:

```text
monochange ci verify --job <id> --conclusion <success|failure|skipped> --commit <sha> --branch <branch> --prior-decision <y|n>
```

`cancelled`, `skipped`, and unconfigured jobs are skipped. Run verification on `push` to the default branch with `always()` (plus a successful gate) after restoring the `gate` job's ledger snapshot so `verify` has the commit's `would_run` record, then save the verified `.monochange/ci-memory.json` under the `monochange-ci-memory-verified-*` key.

## Authentication and provider overrides

`provider`, `model`, `api-key`, `api-url`, and `cloudflare-account-id` are passed only when set; otherwise the CLI reads `[ci]` from `monochange.toml`. `api-key` and `auth-token` are masked with `core.setSecret` and never logged.

`auth-token` maps to the CLI's `--token` flag for repository-scoped CI history. `require-auth` adds `--require-auth` and defaults to `false`. Create a token once with `monochange ci auth init` and store it as a repository secret.

`setup-monochange` behaves like the other monochange actions: `true` auto-resolves the CLI, `false` requires `monochange` on `PATH`, and any other string is a custom command. `working-directory` defaults to `.` and must contain `monochange.toml`.
