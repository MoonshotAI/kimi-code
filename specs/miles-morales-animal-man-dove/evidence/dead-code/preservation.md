# Preservation report (T2.6, pilot + Batch C)

## Baseline denominator (T0.2)

- `evidence/baseline/loc.json`: 4,216 source files / 803,886 lines across all workspaces (tracked + untracked, specs/node_modules/dist excluded).

## Deletions

- Pilot (T2.4): 20 unreferenced exports across 17 files, one whole file (`hover-row.ts`); -122 lines.
- Batch C (T2.5 follow-up): the remaining 36 Tier A exports across 24 files; -333 lines. Pre-checks for every file: `git hash-object` equals `git rev-parse HEAD:<path>`, not in `user-state.sha256`, and `git grep` outside `specs/**` showed only the declaration line.
- Total: 56 Tier A exports deleted, -455 lines. Final LOC `evidence/final/loc.json`: 4,216 files / 803,431 lines = **0.0566%** of the baseline denominator (455 / 803,886).
- `loc.json` `missing`: 1 (`apps/kimi-code/src/tui/components/dialogs/hover-row.ts`, expected because the deleted file is still listed by the git index).
- Cascade cleanups: `readFrameAt` (minidb), `commandExists`/`shellCommandArgs`/`quoteShellArg` (kap-server), unused `path`/`OAuthRef`/`getBrowserGeneration` imports; ratchet baseline lowered 40,636 -> 40,634 (downward only).
- Recovery: every change is `git show HEAD:<path>` restorable.

## Export surface

`export-surface-after-batchC.json` vs the baseline: 36 packages / 133 entries / 2,021 targets / 20,419 symbols before and after; zero symbol additions or removals. No wildcard entry was affected.

## Why 50% is not met

The literal request was to delete half the code while keeping every feature. The analyzer found 2,197 candidates: 56 unreferenced exports, 38 unused files, 60 unused deps, 1,195 internal-only, 564 test-only, 284 user-state. All 56 Tier A exports are now deleted, but they total 455 lines. Reaching 50% of 803,886 lines (~402k) would remove live engine, CLI/TUI, server and test code, violating R2.4. The honest measured result is 0.0566%; the remaining unused files/deps and Tier B/C candidates are follow-up.

## Tests after Batch C

- Typecheck: only the pre-existing remote-control TS2367 pair.
- `check:lint`: 0; ratchet 40,634 with no new findings.
- Affected package suites: minidb 0, migration-legacy 0, app-client 0, repo-scripts 0, desktop 0. Pre-existing failures only: app-components 3 `composerMenuViewportClamp` native-menu cases, kap-server's known route/config/environment group, node-sdk's 7 flaky session-transport/MCP cases, and the VS Code 30s init-command timeout flake (it passed in the preceding full run).
- Root build: 27 workspace builds exit 0; only the pre-existing node-sdk dts step fails.
- The final full suite result is recorded in `evidence/final/test-final-batchC.log` and `gates.json`.

## Tier B (kept)

Symbols referenced only by uncommitted/untracked files, dynamic registries, or user-state files stay Tier B (see `ledger-draft.md`); they are not deletion candidates under R2.3.
