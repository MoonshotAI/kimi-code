# 桌面端 TUI 对齐与规划/执行运行时改造 — Design

## Architecture

### Workstreams (organizational, not delivery stages)

```
Parity workstream
  registry/keybindings/dialogs/panes/status/transcript/controllers
    → tuiParityLedger.ts → tuiParityMatrix.test.ts / family tests
    → desktopChange + verificationEvidence → tuiParityFinal.test.ts

Runtime workstream
  specRunKey / specRunService (existing state machine)
    ├─ specLedger / specTaskGraph / specToolPolicy
    ├─ specWorker (A test+stub, B implementation)
    ├─ specContextPack / specReadGuard / specVerifierCommandGuard
    ├─ specVerifierService (items/dataFlow/evidence)
    ├─ specFormat (Spec-Format / Scope-Matrix)
    ├─ specReferenceMatrix / specAudit (preflight)
    └─ specTestBaseline / specCodeGate
```

One completion gate: all tasks T0.1–T2.12 plus the independent verifier. The workstreams are dependency groups, not separate deliveries.

## Completion and install model

A running Windows process cannot replace its own exe. The spec-goal run is that process, so install is a post-run step with a post-restart check:

1. T1.8/T2.10 build `dist-native/bin/win32-x64/kimi.exe` and the desktop installer in `apps/desktop/dist-app`; T1.8 creates `scripts/install-local.mjs` with `--plan`/`--install`: installed exe from `process.execPath` if `kimi.exe`, else `%USERPROFILE%\.kimi-code\bin\kimi.exe` (`--kimi-dir` override); source from `dist-native/bin/win32-x64/kimi.exe`; `--plan` verifies source/dir and prints backup/swap/desktop paths, exit 0; `--install` writes a detached helper (PID/source/target) and the helper swaps after exit, hashes, runs the NSIS `/S` installer, and writes `.install/install-result.json`.
2. The helper backs up `kimi.exe`, writes a detached PowerShell helper that waits for the current PID to exit, swaps `kimi-new.exe` over `kimi.exe`, computes SHAs, backs up `%LOCALAPPDATA%\Programs\Kimi Code`, runs the NSIS installer with `/S`, and writes `.install/install-result.json`:
   `{builtSha256, installedSha256, version, desktopBackup, installerExitCode, at}`.
3. T2.10 ends after the code/build/plan gates and writes `pending-restart.json` with the built exe path.
4. The user stops the old session, starts `dist-native/bin/win32-x64/kimi.exe`, and resumes; the new binary has `SpecRequestInstall`/`spec-install-check`; T2.12 calls `SpecRequestInstall` to block with `install_pending`.
5. The user runs `bun scripts/install-local.mjs` with the new binary; the detached helper swaps after the old process exits.
6. The user relaunches `kimi`, runs `/spec resume`, and T2.11 runs `kimi spec-install-check`; it validates the SHA pair, version, desktop backup, installer exit, and desktop exe; startup screenshot is manual evidence. Success closes the completion gate.

This is an explicit concurrency model, not a deferred feature: T2.11 is a task with its own Verify/Pass/Evidence/Report.

## Parity workstream contracts

- `TuiParityEntry`:
  - `id`, `tuiSource`, `expected`
  - `status: 'parity' | 'equivalent' | 'todo' | 'excluded'`
  - `desktopChange?`, `verificationPlan?`
  - `verificationEvidence?: { testFile, testName, command, exitCode }`
  - `reason?`
- `APPROVED_EXCLUSIONS`: `editor`, `reload-tui`, `web`, `desktop`, `exit`, `clipboard`, `find`, `workspace`, `export-debug-zip`.
- `APPROVED_KEYBINDING_EXCLUSIONS`: empty by default; an addition requires a spec revision. T1.6 may not exclude a keybinding outside this list.
- The spec approval is the user confirmation of this list; `excluded` ids must be a subset. A new exclusion requires a spec revision/re-approval. There is no runtime AskUserQuestion.
- `tuiParityLedger.test.ts` checks structure and evidence references; `tuiParityFinal.test.ts` checks `todo === 0` in T1.8.
- Family tests: commands (`apps/desktop/tests/renderer/tuiParityCommands.test.ts`), dialogs (`packages/app-components/test/tuiParityDialogs.test.ts`), panes (`tuiParityPanels.test.ts`), keybindings (`tuiParityKeybindings.test.ts`), transcript (`tuiParityTranscript.test.ts`), runtime (`tuiParityRuntime.test.ts`). The app-components files are added to `kimi.vitestSuites` and run with `--environment jsdom`.
- `tuiParityEvidence.test.ts` iterates `verificationEvidence` and executes each recorded command, failing on an exitCode mismatch; T1.8 runs it after the family tests.

## Runtime workstream contracts

### Ledger

`ledger.json` (only for `ledger-v1`) is runtime-owned and frozen during the run:

```json
{
  "version": 1,
  "specId": "...",
  "revisionSha256": "...",
  "tasks": [
    {
      "id": "T2.1",
      "status": "PENDING",
      "attempts": 0,
      "evidence": [
        {
          "round": 1,
          "blob": "spec/<id>/verify/v1.md",
          "section": "T2.1",
          "command": "bun test ...",
          "exitCode": 0,
          "fileLine": "...:42"
        }
      ]
    }
  ],
  "requirements": [{ "id": "R4", "taskIds": ["T2.1"] }]
}
```

- `tasks[]` ids equal `tasks.md`; `requirements[]` ids equal `requirements.md`; `Covers:` is many-to-many.
- `DONE` is written from each verifier round's per-task `items`; a later failed round reverts affected `DONE` to `PENDING`; completion requires all `DONE` and the final verifier ok.
- `ledger.json` is in `SPEC_GENERATED_FILES`; `recordVerification` also writes `spec/<id>/verify/vN.json` with `{items, evidenceByTask}`; missing/corrupt recovery reads that JSON, rebuilding `DONE` from structured evidence and marking everything else `UNKNOWN` + block. No automatic `PENDING` resurrection.

### Task schema and DAG

`tasks.md` fields: `Covers:`, `Verify:`, `Pass:`, `Evidence:`, `Report:`, `Target-Files:`, `Target-Tests:`, `Test-Command:`, `Data-Flow:`, `Target-Symbol:`, `State-Transitions:`, `Edge-Cases:` (≥2), `Depends:`.

`specAcceptanceLint` parses them and rejects cycles; `specTaskGraph` produces topological order; same-layer independent tasks batch 1–4 per turn; no `Depends` keeps legacy order.

### Tool policy and worker

- `ledger-v1` authoring: no shell; `Read`/`Grep`/`Glob`; `Write`/`Edit` only in the spec directory.
- `ledger-v1` implementing: main agent no `Bash`; `Write`/`Edit` only spec dir; `Agent` with any profile other than `spec-worker`/`spec-verifier` is vetoed (tested).
- `spec-worker`: `Read`/`Write`/`Edit` only; A phase writes `Target-Tests` + compileable `Target-Files` stub; `specTestBaseline` runs `Test-Command` red; B phase replaces stubs; read/write guards enforce the phase.
- verifier: existing `spec-verifier` with `Read`/`Glob`/`Grep`/`Bash`; `specVerifierCommandGuard` is a `beforeToolExecute` hook with an allowlist: `bun test`, `bun run test|typecheck|check:lint|check:deep-imports|check:boundaries|check:prompt-ownership`, `tsc --noEmit`, `vitest run`, read-only `git status|diff`, and `cd <workspace-relative> && <allowed>`; it rejects `bun -e`, `node -e`, `python -c`, `sh -c`, redirection, `tee`/`rm`/`mv`/`cp`/`mkdir`/`touch`, `git commit`, and absolute paths outside the workspace. `trackedSignature` includes tracked + non-ignored untracked.
- Legacy spec keeps the existing main-agent flow and prompt.

### Evidence plumbing

- `SpecVerificationResult` already has `items`; `SpecVerificationInput`/`SpecRunVerified` add optional `items`/`evidenceByTask` with replay defaults.
- `SpecVerifierService` reads `Data-Flow` from `spec.files['tasks.md']` before `normalizeItems`. Code task = `ledger-v1` with `Data-Flow: required`; legacy tasks never require trace.
- `SpecVerificationItem` adds optional `dataFlow`/`trace`, `command`/`exitCode`/`fileLine`; `SpecVerificationCheck` adds optional `taskId`; prompt and `normalizeItems` parse them; the ledger uses structured fields only.
- `submitForReview` passes `result.items` to `recordVerification`/ledger; `DONE` requires `ok` + non-empty evidence.
- `acceptance-report.md` is not added; the implementer report is embedded in `verification.md`.
- `SpecSubmitForReviewTool` writes `verification.md`/blob, so its metadata changes to a writing side effect; registration test added.

### Format and approval

- `Spec-Format: ledger-v1` at the top of `requirements.md`; absent = legacy.
- `Scope-Matrix` fenced JSON: `{"version":1,"dimensions":[{"id","toy","fullProduction","active"}]}`; `active=true` means Full Production, `false` means vetoed; `toy` is descriptive.
- The user vetoes by rejecting the approval with feedback naming dimensions; the model revises the matrix and re-approves; the approval UI is read-only. Spec approval is the scope confirmation.
- `prepareApproval` (async) validates the matrix; `approve()` uses the prepared state.
- `specService.guardToolExecution` for `ledger-v1` in auto still calls `review.requestApproval(event)`; `undefined`/reject vetoes. `exitSpecModeTool` is unchanged.

### Preflight audit

- Input: the spec's `requirements.md` entities/operations/boundaries plus the `design.md` reference list; matrix JSON `{entities,lifecycles,exceptions,cells:[{entity,lifecycle,exception,taskIds,covered}]}`; `specAudit` diffs cells against task `Covers:` and merges findings as `## Reference audit` into the `recordPreflight` report.

### Anti-shell, TestBaseline, coverage, token

- `scripts/checks/anti-shell.mjs`: `.vue` via `vue/compiler-sfc` `parse` (`descriptor.script` + `descriptor.scriptSetup`, line offsets); full production files; test files keep structural exemption but scan `SUPPRESSION`/`TODO`; baseline `scripts/checks/anti-shell-baseline.json` (key `relativePath|ruleId|normalizedSnippetHash`, generated from `origin/main` via `--write-baseline`; `--changed` checks; baseline updates are code changes, not runtime).
- No zero-parameter constant-return AST rule; data-flow review and heterogeneous tests catch `return []`/`return { success: true }`.
- Core interfaces (ledger, task graph, tool policy, context pack, verifier data flow, format, code gate) each have two heterogeneous + one invalid test; persistence tests write real temp storage and re-query.
- `specTestBaseline` uses `IAgentEnvironmentService.acquireWhenReady()` → `EnvironmentLease.environment.process`; missing `process`, a thrown `acquireWhenReady`, or an unavailable environment returns BLOCKED with the capability error; tests cover these branches.
- Coverage: per-package `bun test --coverage`; desktop records Bun and Vitest reports separately (no merge); line coverage + a test/assertion per new branch.
- Token ratio: output tokens / (declared edge cases * 40); <0.5 → warning + one retry; no hard fail.

## Alternatives rejected

- Separate orchestrator/state machine: duplicates `specRunKey`/`specRunService`; ledger is a projection.
- Runtime AskUserQuestion scope confirmation: denied in auto and the run auto-continues; spec approval + approved exclusions is the reachable confirmation.
- In-run install: a running Windows exe cannot be replaced; post-run helper + post-restart check is the correct model.
- Worktree copy for verifier: file tools read `ISessionWorkspaceContext`, not `cwd`; command guard in the existing workspace is simpler and testable.
- New TUI/desktop approval component: reuses `ExitSpecMode`.
- Repo-wide `noUnusedParameters`: unbounded cleanup/false positives; anti-shell baseline + full production scan.
- Versioned exe + hand-written shim: updater does not discover it; the helper swaps the known install path after exit.
- Branch coverage metric: Bun/desktop do not provide a merged branch metric; line coverage + per-branch test evidence is verifiable.
