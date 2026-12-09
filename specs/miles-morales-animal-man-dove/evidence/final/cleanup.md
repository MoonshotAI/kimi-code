# T5.5 cleanup and final state audit

## User-state hashes

`evidence/baseline/user-state.sha256` lists 91 pre-existing files. Recomputing sha256 on the final tree (after Batch C):

- changed: 2 — `packages/agent-core-v2/src/app/sessionIndex/sessionIndexService.ts` and `scripts/checks/baselines/oxlint-ratchet.json`, both registered in `spec-touched-user-files.md`.
- missing: 0; all other 89 hashes identical.

## Test residue removed

`export-session.test.ts` (node-sdk) left two untracked debug zips when its runs timed out: `packages/node-sdk/kimi-debug-session_-20261208-025120.zip` and `...034752.zip`. Both removed; no other test residue is untracked.

## `.tmp` comparison

Baseline `tmp-files.txt`: 549 entries. Final walk: 658 entries, 0 baseline entries missing, +109 added. All 109 additions are under `.tmp/verify-m62/node_modules/**`; `.tmp/verify-m62` is dated 2026-12-03 (before this session) and the entries are workspace symlinks/junctions that the baseline walk skipped because they are symlinks. No `.tmp` entry was added by this spec.

## Background tasks and listeners

No active background task remains; the completed tasks are the baseline/final test and gate runs. No listener is bound to ports 58627/58628.

## Scope

`git status --porcelain=v1` has 160 entries (baseline 92). The delta is the spec's own work:

- performance: doctor entry split, W4 sessionIndex `mapBounded`, W2 `toolResultRender.ts` trim dedupe;
- dead code: pilot (apps/kimi-code/app-client) and Batch C deletions in apps/desktop, apps/vscode, app-client, app-components, kap-server, migration-legacy, minidb, node-sdk, prompt-optimizer;
- audit/perf tooling and tests under `scripts/`, plus `specs/**`;
- `DEVELOP.md` benchmark commands; the ratchet baseline was updated downward only.

`apps/vis` and `docs` carry only their pre-existing user modifications; this spec made no edit there. apps/desktop and apps/vscode received only the Batch C dead-code deletions allowed by R0.3's repo-wide dead-code scope, not the performance/boundary deep audit.
