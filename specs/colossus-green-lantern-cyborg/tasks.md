# 桌面端 TUI 对齐与规划/执行运行时改造 — Tasks

Each task has a concrete acceptance check. Run the narrowest test first; escalate only when the change crosses packages. Never run two suites at once.

## T0 — Contract

### T0.1 Requirements / design / tasks

- Write `requirements.md`, `design.md`, `tasks.md`.
- Covers: none — specification documents, not an implementation requirement.
- Acceptance:
  - Verify: `ls specs/colossus-green-lantern-cyborg/requirements.md specs/colossus-green-lantern-cyborg/design.md specs/colossus-green-lantern-cyborg/tasks.md`
  - Pass: files exist; every task has `Covers:` and `Acceptance:` with `Verify`/`Pass`/`Evidence`/`Report`; `specAcceptanceLint` reports no issue.
  - Evidence: file list + lint output.
  - Report: `verification.md` § T0.1 records the files and lint result.

## T1 — Parity workstream

### T1.1 TUI capability ledger and matrix test

- Create `apps/desktop/tests/renderer/tuiParityLedger.ts`, `tuiParityLedger.test.ts`, `tuiParityFinal.test.ts`; export `APPROVED_EXCLUSIONS`; extend `tuiParityMatrix.test.ts`.
- Enumerate 55 command names from `apps/kimi-code/src/tui/commands/registry.ts`, 47 ids from `packages/pi-tui/src/keybindings.ts:71`, and glob the actual directories (`components/dialogs/*`, `panes/*`, `status-surface/regions/*`, `messages/**`, `markdown/*`, `media/*`, `controllers/*`, `theme/*`, i18n) so a file with no entry fails; do not rely on a static list.
- Each entry: id, TUI source, expected behavior, status, desktopChange, verificationPlan, verificationEvidence (`{testFile, testName, command, exitCode}`), reason.
- Covers: R1
- Acceptance:
  - Verify: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityLedger.test.ts tests/renderer/tuiParityMatrix.test.ts`
  - Pass: every command/keybinding/dialog/pane/status/transcript file has an entry; todo has a plan; parity/equivalent evidence testFile exists, testName appears, exitCode is 0; excluded id ∈ approved list; test fails on a missing entry.
  - Evidence: command + exit code + failure-before log (remove one entry).
  - Report: `verification.md` § T1.1 records 55/47/files and the failure-before case.

### T1.2 Approved exclusions and final ledger

- Use only `APPROVED_EXCLUSIONS` from `design.md`: `editor`, `reload-tui`, `web`, `desktop`, `exit`, `clipboard`, `find`, `workspace`, `export-debug-zip`.
- Re-audit the 9 exemptions; weak ones become `todo` (excluded set shrinks, still a subset); no new exclusion without a spec revision.
- Covers: R2
- Acceptance:
  - Verify: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityMatrix.test.ts tests/renderer/tuiParityLedger.test.ts`
  - Pass: excluded ids ⊆ approved list; each equivalent has a desktop path/test; no unapproved exclusion.
  - Evidence: command + output + exemption table.
  - Report: `verification.md` § T1.2 lists each exemption and disposition.

### T1.3 Commands and modes parity

- Close every command/mode `todo`: plan/spec/swarm/tower/goal/hello-world/superagent/btw/workflow/operation/cron/tasks/plugins/mcp/experiments/import-sessions/fork/title/usage/status/theme/editor; args/availability/aliases/error copy.
- Covers: R1, R2
- Acceptance:
  - Verify: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityLedger.test.ts tests/renderer/tuiParityCommands.test.ts`
  - Pass: every command/mode entry is parity/equivalent with an executed test; no todo in this family.
  - Evidence: command + exit code + per-entry test names.
  - Report: `verification.md` § T1.3 lists each command and test.

### T1.4 Dialogs and settings parity

- Close every dialog/settings `todo`: permission/trust/question/API key/provider/coding plan/update/survey/prompt optimizer/custom registry/cache hint/feedback/undo/worktree/model switch/locale.
- Extend `packages/app-components/test/tuiParityDialogs.test.ts`; add it to `packages/app-components/package.json` `kimi.vitestSuites`.
- Covers: R1
- Acceptance:
  - Verify: `cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityDialogs.test.ts`
  - Pass: every dialog/settings entry is parity/equivalent with an executed test; no todo in this family.
  - Evidence: command + exit code + per-entry test names.
  - Report: `verification.md` § T1.4 lists each dialog and test.

### T1.5 TUI panes and status parity

- Close every TUI pane/status `todo`: `btw-panel`, `activity-pane`, `survey-panel`, `queue-pane`, status regions (approval/updates/stats/superagent).
- Extend `packages/app-components/test/tuiParityPanels.test.ts`; add it to `kimi.vitestSuites`.
- Covers: R1
- Acceptance:
  - Verify: `cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityPanels.test.ts`
  - Pass: every pane/status entry is parity/equivalent with an executed test; no todo in this family.
  - Evidence: command + exit code + per-entry test names.
  - Report: `verification.md` § T1.5 lists each pane/status entry and test.

### T1.6 Keybindings and input parity

- Map the 47 `TUI_KEYBINDINGS` to desktop shortcuts or documented exclusions from `APPROVED_KEYBINDING_EXCLUSIONS` (empty by default; additions require a spec revision); cover app-level keys.
- Extend `packages/app-components/test/tuiParityKeybindings.test.ts` (create if absent) and add it to `kimi.vitestSuites`; update `ShortcutsPanel`/`keymap`.
- Covers: R1
- Acceptance:
  - Verify: `cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityKeybindings.test.ts && cd ../.. && cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/shortcut-registration.test.ts && cd ../.. && cd packages/app-client && bun --bun vitest run --configLoader native test/composer-keymap.test.ts`
  - Pass: each of the 47 ids has a mapping or approved exclusion; ShortcutsPanel/keymap tests pass.
  - Evidence: command + exit code + mapping table.
  - Report: `verification.md` § T1.6 lists the 47 ids and dispositions.

### T1.7 Transcript parity

- Close every transcript `todo`: tool renderers, plan box, goal panel, swarm/hello-world markers, usage panel, read group, diff preview, mermaid/code highlight, inline image.
- Extend `packages/app-components/test/tuiParityTranscript.test.ts` (create if absent) and add it to `kimi.vitestSuites`.
- Covers: R1
- Acceptance:
  - Verify: `cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityTranscript.test.ts`
  - Pass: every transcript entry is parity/equivalent with evidence; no todo.
  - Evidence: command + exit code + screenshot paths.
  - Report: `verification.md` § T1.7 lists each transcript entry and evidence.

### T1.9 Controllers, config, theme, i18n parity

- Close every controller/config/theme/i18n `todo`: session/streaming/subagent/task/cache hint/prompt optimizer; config/theme/i18n surfaces.
- Extend `packages/app-components/test/tuiParityRuntime.test.ts` (create) and add it to `kimi.vitestSuites`.
- Covers: R1
- Acceptance:
  - Verify: `cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityRuntime.test.ts`
  - Pass: every controller/config/theme/i18n entry is parity/equivalent with evidence; no todo.
  - Evidence: command + exit code + per-entry test names.
  - Report: `verification.md` § T1.9 lists each entry and test.

### T1.8 Parity verification, evidence runner, build and plan

- Create `apps/desktop/tests/renderer/tuiParityEvidence.test.ts`: iterate `verificationEvidence`, execute each `command`, fail on an exitCode mismatch.
- Create `scripts/install-local.mjs` (backup/detached swap/SHA/desktop `/S`/`install-result.json`).
- Run family tests, root test, coverage, typecheck, lint, anti-shell; spawn a fresh `draft-reviewer` subagent with `git diff HEAD` + untracked files for the independent data-flow review; build TUI/desktop; run `scripts/install-local.mjs --plan`.
- Covers: R3
- Acceptance:
  - Verify: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityLedger.test.ts tests/renderer/tuiParityFinal.test.ts tests/renderer/tuiParityEvidence.test.ts && cd ../.. && bun run test && bun run test:coverage && cd apps/desktop && bun run typecheck && cd ../.. && bun run check:lint && bun scripts/checks/anti-shell.mjs --changed origin/main && (cd apps/kimi-code && bun run build:native:bun:release) && (cd apps/desktop && bun run dist) && bun scripts/install-local.mjs --plan`
  - Pass: all green; evidence runner matches exit codes; data-flow review finds no constant-return/unconsumed-input/empty-branch/logic-gap; build artifact SHA recorded; install plan validates.
  - Evidence: commands + exit codes + review table + evidence runner output + build SHA + plan output.
  - Report: `verification.md` § T1.8 records the gates, review, build SHA, and plan.

## T2 — Runtime workstream

Every T2 task creates the test files named in its `Test-Command:`/`Verify:`; no test is assumed to pre-exist. `Test-Command:` is the narrow test; `Verify:` is the full gate.

### T2.1 Requirement/task ledger

- Add `specLedger.ts`/`specLedgerProjection.ts`; extend `spec.ts` (`ledger.json`, optional items/evidenceByTask), `specRunService.ts`, `specRunOps.ts`; `recordVerification` writes `spec/<id>/verify/vN.json` with `{items, evidenceByTask}`; recovery reads that JSON.
- States `PENDING`/`DONE`/`BLOCKED`/`UNKNOWN`; DONE per round; failure reverts; missing/corrupt ledger uses latest verification blob items, else UNKNOWN + block.
- Covers: R4
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specLedger.test.ts test/features/spec/specLedgerRecovery.test.ts test/features/spec/specLedgerEvidence.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specLedger.test.ts test/features/spec/specLedgerRecovery.test.ts test/features/spec/specLedgerEvidence.test.ts`
  - Pass: state transitions match design; DONE without structured evidence rejected; id mismatch fails; recovery does not resurrect PENDING.
  - Evidence: command + exit code + failure-before cases.
  - Report: `verification.md` § T2.1 lists each state/recovery case.

### T2.2 Task DAG and schema

- Add `specTaskGraph.ts`; extend `specAcceptanceLint.ts` to parse Target-Files/Target-Tests/Test-Command/Data-Flow/Target-Symbol/State-Transitions/Edge-Cases/Depends and reject cycles; update `specRunPrompt.ts` for batches.
- Covers: R5
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specTaskGraph.test.ts test/features/spec/specAcceptanceLint.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specTaskGraph.test.ts test/features/spec/specAcceptanceLint.test.ts`
  - Pass: topo order, cycle rejection, 1–4 batch, legacy tasks unchanged; missing ledger-v1 fields fail.
  - Evidence: command + exit code + table-driven cases.
  - Report: `verification.md` § T2.2 lists DAG/schema cases.

### T2.3 Tool policy and worker A/B phases

- Add `specToolPolicy.ts`, `specWorker.ts`, `specWorkerProfile.ts`; register `spec-worker`; enforce authoring no shell, main agent no Bash/Write outside spec, worker Read/Write/Edit, A writes Target-Tests + stub, B replaces stubs; test `Agent` with coder profile vetoed.
- Covers: R6
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specToolPolicy.test.ts test/features/spec/specWorkerIsolation.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specToolPolicy.test.ts test/features/spec/specWorkerIsolation.test.ts`
  - Pass: phase/tool matrix holds; worker cannot read tasks.md; A allows tests+stub, B rejects stubs; coder profile vetoed; legacy unchanged.
  - Evidence: command + exit code + matrix cases.
  - Report: `verification.md` § T2.3 lists the tool/worker matrix.

### T2.4 Context pack and read/write guards

- Add `specContextPack.ts`, `specReadGuard.ts`; card includes Covers/Verify/Pass/Evidence/Report, contracts, Target-Files, Target-Tests, Test-Command, Data-Flow, Target-Symbol, State-Transitions, Edge-Cases, Depends, conventions, last verdict.
- Covers: R6
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specContextPack.test.ts test/features/spec/specReadGuard.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specContextPack.test.ts test/features/spec/specReadGuard.test.ts`
  - Pass: card contains required fields, excludes backlog; reading tasks.md vetoed; Target-Files allowed; write guard per phase.
  - Evidence: command + exit code + projection snapshot.
  - Report: `verification.md` § T2.4 lists card fields and guard cases.

### T2.5 Evidence gate, DONE ownership, verifier dataFlow

- Wire `result.items` through `SpecVerificationInput`/`SpecRunVerified` (optional); ledger writes DONE; add dataFlow/command/exitCode/fileLine/taskId; read Data-Flow from tasks.md in `SpecVerifierService`; trackedSignature includes non-ignored untracked; update `SpecSubmitForReviewTool` metadata; add `specVerifierCommandGuard` beforeToolExecute.
- Covers: R7
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specRun.test.ts test/features/spec/specVerifierDataFlow.test.ts test/features/spec/specVerificationPrompt.test.ts test/features/spec/specVerifierCommandGuard.test.ts test/features/spec/specSubmitForReviewTool.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specRun.test.ts test/features/spec/specVerifierDataFlow.test.ts test/features/spec/specVerificationPrompt.test.ts test/features/spec/specVerifierCommandGuard.test.ts test/features/spec/specSubmitForReviewTool.test.ts`
  - Pass: DONE without items rejected; dataFlow/command/exitCode/fileLine/taskId parsed; write commands vetoed; metadata updated; old events replay.
  - Evidence: command + exit code + failure-before cases.
  - Report: `verification.md` § T2.5 lists evidence/guard cases.

### T2.6 Spec format, Scope-Matrix, auto approval

- Add `specFormat.ts`, `spec-format` CLI, `commands.ts` registration, `apps/kimi-code/test/cli/specFormat.test.ts`; parse Spec-Format/Scope-Matrix; `prepareApproval` validates; `specRunService` reads the format and enables the ledger for ledger-v1 (T2.1 service is dormant until this task); `guardToolExecution` for ledger-v1 auto calls requestApproval and vetoes undefined.
- Covers: R8
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specFormat.test.ts test/features/spec/scopeMatrix.test.ts test/features/spec/exitSpecModeAutoScope.test.ts && cd ../.. && cd apps/kimi-code && bun test test/cli/specFormat.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specFormat.test.ts test/features/spec/scopeMatrix.test.ts test/features/spec/exitSpecModeAutoScope.test.ts && cd ../.. && cd apps/kimi-code && bun test test/cli/specFormat.test.ts`
  - Pass: legacy unchanged; malformed/empty matrix rejected; auto ledger-v1 still asks and blocks on undefined; CLI check exits 0/1.
  - Evidence: command + exit code + CLI output.
  - Report: `verification.md` § T2.6 lists format/auto/CLI cases.

### T2.7 Reference matrix and preflight audit

- Add `specReferenceMatrix.ts`, `specAudit.ts`; input is `requirements.md` + `design.md` reference list; matrix JSON as designed; `specAudit` diffs cells vs `Covers:` and merges `## Reference audit` into `recordPreflight`; no separate `spec-review.md` writer.
- Covers: R9
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specReferenceMatrix.test.ts test/features/spec/specAudit.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specReferenceMatrix.test.ts test/features/spec/specAudit.test.ts`
  - Pass: seeded missing requirement found; report merge preserves preflight content; no double write.
  - Evidence: command + exit code + seeded case.
  - Report: `verification.md` § T2.7 lists matrix/audit cases.

### T2.8 Anti-shell, TestBaseline, coverage, token

- Extend anti-shell (.vue both scripts, full production files, test SUPPRESSION scan, baseline key/file/`--write-baseline`/`--changed`); add `specTestBaseline.ts`, `specCodeGate.ts`; token ratio = output tokens/(edge cases*40), <0.5 warning + one retry; core interfaces 2 heterogeneous + 1 invalid; wire A/B; coverage/token warning.
- Covers: R10
- Test-Command: bun scripts/checks/anti-shell.mjs --changed origin/main && bun test scripts/checks/anti-shell.test.mjs && cd packages/agent-core-v2 && bun test test/features/spec/specTestBaseline.test.ts test/features/spec/specCodeGate.test.ts
- Acceptance:
  - Verify: `bun scripts/checks/anti-shell.mjs --write-baseline --base origin/main && bun scripts/checks/anti-shell.mjs --changed origin/main && bun test scripts/checks/anti-shell.test.mjs && cd packages/agent-core-v2 && bun test test/features/spec/specTestBaseline.test.ts test/features/spec/specCodeGate.test.ts && cd ../.. && bun run test:coverage`
  - Pass: Vue empty shell caught; test suppression caught; baseline from origin/main; red requires assertion failure; Environment.process missing/acquireWhenReady throw/unavailable blocks; token warning only.
  - Evidence: command + exit code + fixture logs.
  - Report: `verification.md` § T2.8 lists anti-shell/baseline/token cases.

### T2.9 Compatibility and fixture

- Run legacy files + `ledgerV1Fixture.test.ts` (scope/worker/evidence/recovery); create `specs/_fixtures/ledger-v1/` and `ledger-v1-bad/`.
- Covers: R11
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specRun.test.ts test/features/spec/specGoalGuard.test.ts test/features/spec/specGuard.test.ts test/features/spec/enterSpecModeTool.test.ts test/features/spec/exitSpecModeTool.test.ts test/features/spec/injection/specModeInjection.test.ts test/features/spec/specOps.test.ts test/features/spec/ledgerV1Fixture.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specRun.test.ts test/features/spec/specGoalGuard.test.ts test/features/spec/specGuard.test.ts test/features/spec/enterSpecModeTool.test.ts test/features/spec/exitSpecModeTool.test.ts test/features/spec/injection/specModeInjection.test.ts test/features/spec/specOps.test.ts test/features/spec/ledgerV1Fixture.test.ts`
  - Pass: legacy files green; fixture covers the four flows; no old spec forced to ledger-v1.
  - Evidence: command + exit code + fixture output.
  - Report: `verification.md` § T2.9 lists each legacy file and fixture case.

### T2.10 Final gates, build and plan

- Create `SpecRequestInstall`/`install_pending`/`spec-install-check` CLI/`install-local.mjs` in this task; build TUI/desktop; run `install-local.mjs --plan`; write `pending-restart.json` with the built exe path and instruct the user to stop the old session and restart with that exe; do not call `SpecRequestInstall` in the old binary.
- Run anti-shell, coverage, lint, typecheck, deep-imports, boundaries, prompt-ownership; independent data-flow review over git diff HEAD + untracked; build TUI/desktop; `install-local.mjs --plan`.
- Covers: R11
- Test-Command: bun scripts/checks/anti-shell.mjs --changed origin/main && bun run test:coverage && bun run check:lint && bun run typecheck && bun run check:deep-imports && bun run check:boundaries && bun run check:prompt-ownership && (cd apps/kimi-code && bun run build:native:bun:release) && (cd apps/desktop && bun run dist) && bun scripts/install-local.mjs --plan && (cd packages/agent-core-v2 && bun test test/features/spec/specInstallPending.test.ts) && (cd apps/kimi-code && bun test test/cli/specInstallCheck.test.ts)
- Acceptance:
  - Verify: `bun scripts/checks/anti-shell.mjs --changed origin/main && bun run test:coverage && bun run check:lint && bun run typecheck && bun run check:deep-imports && bun run check:boundaries && bun run check:prompt-ownership && (cd apps/kimi-code && bun run build:native:bun:release) && (cd apps/desktop && bun run dist) && bun scripts/install-local.mjs --plan && (cd packages/agent-core-v2 && bun test test/features/spec/specInstallPending.test.ts) && (cd apps/kimi-code && bun test test/cli/specInstallCheck.test.ts)`
  - Pass: all green; data-flow review table; build SHA; plan validates; per-package coverage outputs recorded (agent-core-v2 and desktop Bun/Vitest separately).
  - Evidence: commands + exit codes + review table + build SHA + plan output.
  - Report: `verification.md` § T2.10 records gates, review, build SHA, plan.

### T2.12 Install-pending block and resume

- Runs in the restarted new binary (code built by T2.10): call `SpecRequestInstall` to block with `install_pending`; `/spec resume` in `specService.ts` accepts `install_pending` only when `.install/install-result.json` exists and its built/installed SHA match; tests.
- Covers: R3, R11
- Test-Command: cd packages/agent-core-v2 && bun test test/features/spec/specInstallPending.test.ts
- Acceptance:
  - Verify: `cd packages/agent-core-v2 && bun test test/features/spec/specInstallPending.test.ts`
  - Pass: request blocks with `install_pending`; resume without result refuses; resume with matching result continues; mismatched SHA refuses.
  - Evidence: command + exit code + blocked/resume cases.
  - Report: `verification.md` § T2.12 records the block/resume cases.

### T2.11 Post-run install check

- Runs in the restarted new binary (CLI built by T2.10): after T2.12 blocks with `install_pending`, run `bun scripts/install-local.mjs` in a new shell; relaunch `kimi`, `/spec resume`, and run `kimi spec-install-check`. The CLI checks SHA pair, version, desktop backup, installed desktop exe exists; desktop startup is a screenshot in Evidence.
- Covers: R3, R11
- Test-Command: manual: bun scripts/install-local.mjs; later kimi spec-install-check
- Acceptance:
  - Verify: `manual: run bun scripts/install-local.mjs in a new shell after the spec process exits, relaunch kimi, run kimi spec-install-check`
  - Pass: install-result.json builtSha256 = installedSha256; version matches; desktopBackup exists; installerExitCode 0; installed desktop exe exists; startup screenshot attached.
  - Evidence: install-result.json + SHA pair + version output + desktop screenshot.
  - Report: `verification.md` § T2.11 records the result file, SHA pair, version, and startup.
