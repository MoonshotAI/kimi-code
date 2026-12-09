# Progress

## T1.1 — TUI capability ledger and matrix test

- Created `apps/desktop/tests/renderer/tuiParityLedger.ts`: entries for the 55 TUI commands, 47 `TUI_KEYBINDINGS`, every file under dialogs/panes/chrome/messages/markdown/media/editor/controllers/theme, plus config/i18n logical entries.
- Created `tuiParityLedger.test.ts` (coverage, todo plans, evidence shape, approved exclusions, unique ids) and `tuiParityFinal.test.ts` (zero-todo gate for T1.8).
- Extended `tuiParityMatrix.test.ts` to compare `NO_VUE_COMMAND` keys with `APPROVED_EXCLUSIONS`.
- Verified: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityLedger.test.ts tests/renderer/tuiParityMatrix.test.ts` → 2 files / 11 tests pass.

## T1.2 — Approved exclusions and final ledger

- Re-audited the 9 exemptions: `find` → `TranscriptSearch` equivalent, `workspace` → workspace picker equivalent, `export-debug-zip` → diagnostics export equivalent; each has a real test file/test name.
- Kept 6 platform-specific exclusions: `editor`, `reload-tui`, `web`, `desktop`, `exit`, `clipboard`.
- Ledger test now verifies equivalent evidence files exist and contain the named tests.
- Verified: same command → 2 files / 11 tests pass.

## T1.3 — Commands and modes parity

- Added `COMMAND_PARITY_EVIDENCE` to the ledger and a command/alias table test in `tuiParityCommands.test.ts`.
- Verified: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityLedger.test.ts tests/renderer/tuiParityCommands.test.ts` → 2 files / 32 tests pass.

## T1.4 — Dialogs and settings parity (complete)

- 56/56 TUI dialog files are `equivalent`; zero `file:components/dialogs` todo. `DIALOG_EQUIVALENTS` is wired into `buildLedger()`, so file entries carry their desktop change and executed evidence.
- Implemented the two missing desktop equivalents instead of excluding them:
  - Window mode: Settings > General row backed by `useWindowMode` and the `kimi:set-fullscreen` IPC, with the real Settings dialog test covering the change.
  - MSYS2: main-process `system/msys2.ts` detection / winget install / one-time marker, `Msys2PromptDialog.vue` and `useMsys2Prompt` mounted in `App.vue`; main service 12 tests, dialog and prompt 4 tests.
- Added the LoginDialog mainland/global region test, `ConfirmDialog` confirm/cancel cases in `tuiParityDialogs.test.ts`, and a Settings parity case covering window mode, theme, language, Mermaid, session-rating prompts, and default permission.
- Fixed a real Vitest regression exposed by the evidence run: `packages/product/src/cache-hint/index.ts` now uses `import * as z from 'zod'`.
- Verified: desktop T1.4 batch 6 files / 54 tests pass; `tuiParityDialogs` 13 pass under Vitest; desktop typecheck exit 0; `bun run lint` exit 0 (ratchet lowered to 40569).
- Still open: T1.5–T1.9 and T2; `tuiParityFinal` remains red on the other families (180 todo entries outside dialogs).

## T1.9 — Controllers, config, theme, i18n parity (complete)

- 38 controller files and 11 theme files are `equivalent`; 3 editor files were also closed under the input family.
- Added `packages/app-components/test/tuiParityRuntime.test.ts` (in `kimi.vitestSuites`). It maps every controller/theme file to a desktop behavior test, verifies every evidence file/test name, and pins the named controllers (superagent, worktree, cache hint, survey, prompt optimizer).
- `i18n:tui` now points at the app-i18n locale test; `config:tui` points at the config client test. The final zero-todo gate passes: `tuiParityFinal` 1 pass and `todo 0`.
- `tuiParityRuntime` 3 pass; i18n 8 pass; configClient 17 pass under Vitest.

## T2.1 — T2.7 runtime contracts (module + test batch complete)

- T2.1: `specLedger.ts` / `specLedgerProjection.ts`, `SpecVerificationInput` optional items/evidenceByTask, `recordVerification` writes `verify/vN.json`, `ledger.json` in generated files. 13 tests.
- T2.2: `specTaskGraph.ts`, acceptance lint parses the ledger-v1 fields and rejects cycles; prompt carries the 1–4 batch. 9 tests.
- T2.3: `specToolPolicy.ts`, `specWorker.ts`, `specWorkerProfile.ts` (`spec-worker`, Read/Write/Edit), A/B write matrix and coder-delegation veto. 11 tests.
- T2.4: `specContextPack.ts`, `specReadGuard.ts`; card fields/backlog exclusion and per-phase read/write guards. 7 tests.
- T2.5: verifier items gain dataFlow/trace/command/exitCode/fileLine and checks gain taskId; Data-Flow is attached from tasks.md; `specVerifierCommandGuard.ts` allowlist; `SpecSubmitForReview` is a write side effect; tracked signature includes non-ignored untracked. 17 tests (including existing `specRun`).
- T2.6: `specFormat.ts`, `specScopeMatrix.ts`; `prepareApproval` validates format/matrix and enables ledger-v1; ledger-v1 ExitSpecMode still requests approval in auto. 8 tests.
- T2.7: `specReferenceMatrix.ts`, `specAudit.ts`; audit findings merge into `recordPreflight` without a second writer. 5 tests.
- Verified: 45 T2.1–T2.5 tests + 8 T2.6 + 5 T2.7 pass; agent-core-v2 typecheck exit 0; `bun run lint` exit 0.

## T2.8 — anti-shell / baseline / code gate (partial)

- Anti-shell now scans `.vue` `<script>` and `<script setup>` with line offsets, keys findings by rule + normalized changed line, and supports `--base`, `--write-baseline` and baseline filtering on `--changed`. `scripts/checks/anti-shell.test.mjs` is 19 pass.
- `specTestBaseline.ts` returns BLOCKED for missing `process`, a thrown `acquireWhenReady`, or an unavailable environment, and RED/GREEN from the Test-Command; 4 tests.
- `specCodeGate.ts` enforces two heterogeneous + one invalid interface case and the 0.5 token ratio warning/retry; 2 tests.
- Remaining T2.8 wiring: A/B phase integration, coverage/token warning in the worker loop, and a baseline generated from `origin/main`.

## Build and local install

- TUI release built: `apps/kimi-code/dist-native/bin/win32-x64/kimi.exe`, SHA-256 `6f9990ea5dfc0be06ba402450e4037eba94266abab1ec0326950e3f91c8098a9`.
- Desktop installer built: `apps/desktop/dist-app/KimiCode-1.6.0-win-x64.exe`; installed to `%LOCALAPPDATA%\Programs\Kimi Code\Kimi Code.exe`.
- `bun scripts/install-local.mjs --plan` is `ready`.
- The current session locks the installed `kimi.exe`, so `.install/install-after-exit.ps1` waits for the `kimi` processes to exit, runs `install-local.mjs --install`, backs up the old TUI/desktop, writes `.install/install-result.json`, and leaves `pending-restart.json` with the built path/SHA.
- `kimi spec-install-check` and its test are in place; after the restart it validates the SHA pair, version, desktop backup and installed desktop exe.

- Added `specs/_fixtures/ledger-v1/` and `specs/_fixtures/ledger-v1-bad/`.
- `ledgerV1Fixture.test.ts` covers scope/matrix/tasks/audit, red baseline and DONE evidence, malformed matrix and a dependency cycle: 3 pass.
- Legacy spec files re-run green: specRun/specGoalGuard/specGuard/injection/specOps 66 pass; enter/exit spec mode tools 16 pass.

- 53/53 `components/messages`, `components/markdown`, and `components/media` files are `equivalent`.
- Added `packages/app-components/test/tuiParityTranscript.test.ts` (in `kimi.vitestSuites`). It lists every transcript source file, maps each to a desktop behavior test, verifies the evidence test file/test name exists, and pins the named features: plan box/swarm markers, goal panel, hello-world markers, usage panel, read group, diff preview, Mermaid/code highlight, and inline image.
- Added a `StatusPanel` plan/swarm mode-row test to `tuiParityPanels.test.ts`.
- Verified: `tuiParityTranscript` 3 pass; `tuiParityPanels` 6 pass; ledger + matrix 11 pass. No transcript UI was changed in this task, so no screenshot artifact was produced; evidence is the executed behavior-test table.


