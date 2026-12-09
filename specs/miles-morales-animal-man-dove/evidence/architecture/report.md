# Architecture review (T4.2)

## Findings

1. **Doctor validation couples CLI startup to the engine root.**
   - `apps/kimi-code/src/cli/v2/validate-config.ts:22` imports `ConfigRegistry` from `@moonshot-ai/agent-core-v2` on purpose: the root import runs every built-in config section's side-effect registration.
   - Impact: `doctor config` loads `src-BgI` (11.1 MB) and `entry-shared` (1.7 MB) before validation; W1b stays at 1.018x.
   - MVC: a config-only registration entry (or precompiled schema) would decouple the doctor from the engine root.
   - Risk: the engine's registration contract and all config sections must be reproduced; a wrong extraction would validate a different schema.
   - Decision: **defer**; condition: startup becomes a priority and the engine owners accept a config-only entry point.

2. **Legacy session list read 2,000 metadata files serially.**
   - `packages/agent-core-v2/src/app/sessionIndex/sessionIndexService.ts:872` `collectAuthoritative` looped `await readSessionSummary` per session.
   - Impact: W4 376.534 -> 38.613 ms (9.75x) after `mapBounded` with 16-way concurrency; 107 sessionIndex/replay tests pass.
   - MVC: use the existing `mapBounded` (already in `sessionIndexSource.ts`) in the legacy branch.
   - Risk: completion-order results; the caller sorts (`canonicalOrder`) or counts, so order is not semantic.
   - Decision: **implemented** (W4 fix).

3. **app-client/app-composer dependency direction is only a dev-edge cycle.**
   - `packages/app-client` imports `app-composer` in 21 source files; `packages/app-composer/package.json:37` declares `app-client` only in `devDependencies`.
   - Impact: the package graph's initial cycle detector treated the dev edge as a runtime cycle; no runtime cycle exists.
   - MVC: the graph tool now records `dependencyKind` and excludes dev edges from `cycles`.
   - Risk: removing the devDependency would break app-composer tests; keep it.
   - Decision: **defer**; no code change.

4. **The full test command aborts on pre-existing per-package test budgets.**
   - `packages/node-sdk` runs with a 1000 ms per-test budget; `apps/vscode` uses a 30 s budget. On this machine the full `bun run test` aborted at `test/export-session.test.ts` (node-sdk) and at `kimi-harness.integration.test.ts` (vscode) in two runs; other packages had pre-existing failures (acp e2e-turn, kap apiSurface/config/environment/prompts/superagentRuntime).
   - Impact: the full suite is not a reliable single-command gate here; per-package runs are needed.
   - MVC: raise the per-test budgets or quarantine the flaky tests; that changes test policy.
   - Risk: raising budgets hides real regressions; changing suite policy is outside this spec.
   - Decision: **defer**; the final gates compare against the T0.3 baseline.

5. **Dead-code candidates are concentrated; only the pilot was deleted.**
   - `evidence/dead-code/analysis.json`: 2,276 candidates (56 unreferenced exports, 116 unused files, 60 unused deps; 1,195 internal-only; 565 test-only; 284 user-state).
   - Impact: the 20-symbol pilot across 17 files was deleted in T2.4 (118 lines, 0.0147% of 803,886); the public export surface stayed at 2,021 targets / 20,419 symbols with zero symbol changes. The remaining 36 Tier A exports, unused files and dependencies stay follow-up.
   - MVC: per-file hash review, Tier A deletion batches, export-surface diff, full gates.
   - Risk: deleting a live dynamic-registry entry; the analyzer has a protected/user-state tier, and T2.4 checks `git hash-object` against HEAD.
   - Decision: **partially implemented** (pilot deleted); the rest deferred.

6. **Package graph misattributed nested workspace sources.**
   - `scripts/audit/package-graph.mjs:12` used the first prefix match; `apps/vis` is both a workspace and the parent of `apps/vis/server` and `apps/vis/web`, so all six source edges of the nested workspaces were reported from `apps/vis`.
   - Impact: the graph's nested-workspace view was wrong (0 outgoing edges from server/web) and the T4.1 fixture could not catch it.
   - MVC: longest-prefix match, matching `scripts/audit/lib/loc.mjs` `workspaceForPath`.
   - Risk: none; the graph is audit-only.
   - Decision: **implemented**; fail-before/after logs and a nested fixture pin it.

## Rejected big approaches

1. **A 100x rewrite of the measured workloads.** Rejected: process start (44.9 ms), engine/module load (W1b 420.8 ms), real file I/O (W4) and the search worker hop are fixed costs; Amdahl caps the bounded changes. See `evidence/perf/why-not-100x.md`.
2. **Delete half the code.** Rejected: the analyzer found 2,276 candidates, not 50% of 803,886 lines; deleting a large fraction would remove live code and the public surface. The bounded Tier A deletion is the only defensible version.
3. **Extract a config-only engine entry for W1b.** Rejected for this run: it is a product-level engine refactor with a schema-parity risk, outside T1.2's static-loading scope. Reconsider if startup becomes a priority.
4. **Lazy per-command registration in the CLI.** Tried (doctor fast path, lazy native workers, doctor chunk split); the doctor validation still loads the engine root, so the 1.5x/15% startup target was not reached. Kept only the chunk split that passes tests; see T1.2 progress.

## Decision summary

- Implemented: 2 (W4 bounded reads; package-graph longest-prefix attribution).
- Deferred: 4.
- Rejected: 4 big approaches.
