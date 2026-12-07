# Spec-Goal 持久化运行、预审与独立验收 — Tasks

Each task has a concrete acceptance check. Run the narrowest test first; escalate only when the change crosses packages.

## Phase 0 — Spec documents

### T0.1 Requirements / design / tasks

- Write `requirements.md`, `design.md`, `tasks.md`.
- Acceptance: files exist and name decisions, state machine, preflight gate, freeze rule, verifier standard, the acceptance-report contract, and every task has `Covers:` and an `Acceptance:` with `Verify:` / `Pass:` / `Evidence:` / `Report:`.

## Phase 1 — Run state, approval, freeze

### T1.1 Durable run state and events

- `features/spec/run/specRunOps.ts`: `specRunKey` (replayable, not undoable), `SpecPreflightReviewed`, `SpecRunStarted`, `SpecRunTurnStarted`, `SpecRunSubmitted`, `SpecRunVerified`, `SpecRunCompleted`, `SpecRunBlocked`, `SpecRunResumed`, `SpecRunCancelled`.
- `specRunKey` stores `preflight`, `blockedKind`, `blockedReason`, round/turns.
- Acceptance: replay tests reconstruct phase/round/turns/lastVerdict/preflight/blockedKind; events are durable; no `.undoable()`.

### T1.2 Approval start + run service wiring

- `AgentSpecService.approve(id)`: require a fresh preflight pass, run the acceptance lint, `recordRevision()` must succeed, confirm the current files still hash to the displayed revision, dispatch `SpecRunStarted`, keep spec active, emit status.
- `AgentSpecRunService` is contributed eagerly (`OnScopeCreated`), calls `agentState.contributeState(specRunKey)`, and subscribes to `SpecRunStarted` to ensure the first implementation turn.
- Wire both paths through `IAgentSpecService.approve`: `ExitSpecModeReview.approvalResult` (after preflight + user approval) and `ExitSpecModeTool.execution` (auto mode, after preflight). `ExitSpecModeReview` catches approval errors and keeps spec active.
- Acceptance: fake loop/state test proves approval keeps `specKey.active=true`, phase=implementing, and does not call `spec.exit()`; stale preflight, failed lint, and snapshot failure each refuse the run; `SpecRunStarted` is observed by an eagerly created run service.

### T1.3 Frozen contract

- Factor `specRevisionBytes(files)` out of `recordRevision`; add `assertContractIntact()`.
- Guard rejects writes to the three frozen files and the runtime-written reports (`verification.md`, `acceptance-report.md`, `spec-review.md`) during implementing/verifying; allows `progress.md`.
- Run `assertContractIntact()` on TurnEnded and before verification; mismatch → `SpecRunBlocked('contract changed after approval')`.
- Acceptance: tests cover tool write rejection, progress write allowed, Bash-style file tamper detected by hash, and block instead of verify.

### T1.4 Phase-aware guard

- Extend `AgentSpecService.guardToolExecution`: authoring unchanged; implementing/verifying allow normal writes except frozen files; `ExitSpecMode` rejected; `TaskStop` allowed; Cron still blocked.
- Acceptance: guard table-driven tests for each phase and tool name.

### T1.5 Acceptance lint at ExitSpecMode

- `run/specAcceptanceLint.ts`: parse task headings from `tasks.md`; require `Covers:` (or `Covers: none` with a reason) and `Acceptance:` with `Verify`, `Pass`, `Evidence`, `Report`; allow `manual:` only with an artifact/step; reject generic values.
- Call from `ExitSpecMode` before review; return the offending task ids and keep spec mode active.
- Acceptance: tests for valid spec, missing Covers, missing block, missing field, generic value, and manual-with-artifact; error lists every offender.

### T1.6 Spec preflight review

- `features/draftReview/`: `DraftReviewVerdict` schema, `draft-reviewer` profile (`Read`, `Glob`, `Grep`), prompt with spec checklist + user request, fresh subagent per review.
- `ExitSpecModeTool.resolveSpecReviewDisplay`: after `recordRevision`, run preflight, dispatch `SpecPreflightReviewed` (authoritative), attach the verdict to the `spec_review` display.
- `ExitSpecModeReview.requestApproval` returns findings instead of the approval dialog when `preflight.ok === false`; `ExitSpecModeTool.execution` refuses in auto mode; `approve()` re-checks the durable record.
- Write `spec-review.md` for audit only; bind to the same revision bytes as `recordRevision`.
- Acceptance: blocking findings prevent the approval dialog; pass attaches the summary; stale hash forces re-review; a forged `spec-review.md` cannot unlock approval; reviewer timeout/parse failure fails closed.

## Phase 2 — Automatic continuation

### T2.1 TurnEnded continuation

- Subscribe to `TurnEnded`; when phase=implementing, spec active, loop idle, no pending continuation → submit one with `origin { kind:'system_trigger', name:'spec_run_continuation' }`.
- Deduplicate with a pending flag; clear it on the turn's end; restore is safe because the in-memory flag is absent.
- Acceptance: fake loop test proves no duplicate submit, no submit during a live turn, and a continuation after a normal turn end.

### T2.2 Continuation prompt and reminder

- `buildSpecRunPrompt` includes spec dir, frozen contract, tasks path, submit instruction, and last verdict findings inside escaped `<untrusted_verifier_findings>`.
- `SpecRunInjection` full/sparse reminder; register with the reminder service.
- Acceptance: prompt snapshot tests for first turn and post-failure turn; findings are escaped; reminder dedup follows the existing injection tests.

### T2.3 Budgets

- Config `spec.run.maxTurns` / `maxVerificationRounds` / `verifierTimeoutMs` / `maxConsecutiveVerifierErrors`.
- `maxTurns` default `0` (unlimited); `maxVerificationRounds` default `12`; both accept `0` for unlimited.
- Before a continuation, enforce `maxTurns`; before verification, enforce `maxVerificationRounds`; at the cap dispatch `SpecRunBlocked('verification round budget exhausted')`.
- Acceptance: tests for the 12-round default, `0` unlimited, cap boundary, and user-visible blocked reason.

### T2.4 Recovery and fork

- On restore: implementing → ensure continuation; verifying → phase=implementing with a recovery prompt; terminal → no continuation.
- Subscribe to `Forked`: cancel the run in the fork with reason `fork`.
- Subscribe to `ContextUndone`: cancel an active run when spec is no longer active (reason `undo`).
- Acceptance: restore tests for implementing/verifying/terminal; fork test proves no continuation in the fork; undo test proves no orphan run.

### T2.5 Reminder handoff

- `SpecModeInjection` reads `specRunKey.phase`; in `implementing` / `verifying` it returns `undefined`.
- `SpecRunInjection` owns the run reminder (full on entry, sparse later).
- Acceptance: run phase injects no authoring reminder; authoring phase still injects the existing full/sparse reminders; run reminder dedup follows the existing injection tests.

### T2.6 Resume a blocked run

- `AgentSpecService.resume()`: require phase=blocked; check `blockedKind` (budget cap, contract hash, verifier errors, specDefect/impossible); `enter(specId)`; dispatch `SpecRunResumed`; run service ensures continuation.
- No preflight/approval repeat; preserve round/turns/preflight/revision.
- Acceptance: budget block resumes only after the cap is raised; unchanged cap/contract tamper/specDefect/complete/cancelled are refused; resume re-enters spec mode and auto-continues; round/turns preserved.

## Phase 3 — Submit tool and independent verifier

### T3.1 SpecSubmitForReview tool

- `tools/spec-submit-for-review/`: schema with required Markdown `acceptanceReport`; reject non-main, non-implementing, concurrent submits; extract task ids from the frozen `tasks.md` and reject a report missing any id.
- Write `acceptance-report.md` from the input; `sideEffect = read`, `repoMutation = none`.
- Pass → complete + `spec.exit()`; fail → phase implementing + findings result; infra error → fail closed and count.
- Acceptance: tool tests cover phase gating, missing task, incomplete claim, pass, fail, error, concurrent submit, and contract tamper.

### T3.2 Verifier profile

- `run/verifierProfile.ts`: `spec-verifier` with `Read`, `Glob`, `Grep`, `Bash`; read-only role; no `Write`/`Edit`/`Agent`.
- Acceptance: profile appears in the catalog; a subagent using it cannot call Write/Edit; tool activation test.

### T3.3 Spawn and prompt

- `SpecVerifierService`: planSpawn/spawn/run with a fresh context per round, auto permission mode, timeout, and abort signal.
- `buildSpecVerificationPrompt`: frozen spec path, revision hash, implementer claims to re-check, evidence standard, test-tamper check, requirement coverage, strict JSON schema; escape untrusted spec data.
- Acceptance: fake subagent test for spawn args, fresh agent per round, timeout/abort, prompt escaping, and that every implementer claim is included for independent verification.

### T3.4 Verdict parsing and validation

- Parse JSON robustly; one repair attempt; validate every requirement/task ok, evidence non-empty, no unverifiable, no specDefect/impossible for a pass.
- Treat inconsistent `ok: true` as failed; missing arrays as failed.
- Acceptance: table tests for valid pass, inconsistent pass, malformed JSON, repair success/failure, specDefect, impossible.

### T3.5 Verification report

- Render `verification.md` with metadata, requirement coverage, task acceptance (Verify/Pass/Actual/Evidence), commands/exit codes, implementer claims marked "not evidence", test integrity, deviations/gaps, verdict.
- Also write `acceptance-report.md` from the tool input and include it in the report's claims section.
- Write via host fs; snapshot blob `spec/<id>/verify/v<N>.md`; add `verification.md`, `acceptance-report.md`, and `spec-review.md` to `SPEC_CLEANUP_FILES` (leave `SPEC_ALL_FILES` as the four user-authored files).
- Acceptance: report contains all required sections; every requirement/task has a row; blob key/sha256 recorded; implementer write to `verification.md` / `acceptance-report.md` is rejected.

### T3.6 Workspace integrity

- Capture tracked `git status` + diff hash before/after verification; if changed, invalidate the round and retry with a fresh verifier; repeated → block.
- Acceptance: fake git test where the verifier modifies a tracked file → round rejected; ignored files do not trigger false positives.

## Phase 4 — Display, protocol, docs

### T4.1 Status event and host mapping

- Add `specGoal?: { phase, round }` to `AgentStatusUpdatedPayload`; emit on start/submit/verify/complete/block/cancel; clear on spec exit.
- Map through KAP event, zod schema, app-core types/mappers, app-client mode store.
- Acceptance: protocol tests/snapshots for each transition; old clients ignore the optional field.

### T4.2 TUI display

- `AppState.specGoal`; session event handler applies/clears it.
- Footer: `spec-goal:<phase>` during a run, `spec:<stage>` in authoring; never in the goal slot.
- `spec_review` display renders the optional preflight summary/findings above the documents.
- Status panel/info line; i18n keys.
- Acceptance: footer tests for implementing/verifying/blocked; goal badge unchanged; `spec-goal` absent when no run; blocking preflight findings appear in the tool result, not the approval dialog.

### T4.3 `/spec` status and cancel

- `SpecDataWire` gains `run`: phase, round, lastVerdict, blockedKind, blockedReason.
- `/spec off` during a run dispatches cancel, exits spec, keeps documents and `verification.md`.
- `/spec resume` calls the new session method; REST adds `POST /sessions/{id}/spec:resume`; SDK/client add the matching method.
- `/spec off` on a blocked run discards it (`SpecRunCancelled('discarded')`); no resume afterward.
- TUI `/spec` grammar accepts `on|off|resume`; errors explain refused resume (budget unchanged, contract tampered, specDefect, complete, cancelled).
- Acceptance: REST test for run fields and resume; cancel test proves no continuation after `/spec off`; discard test clears a blocked run and prevents resume; resume test covers allowed and refused cases; TUI command grammar test.

### T4.4 Docs

- `docs/en|zh/reference/tools.md`: Spec mode now persists; `ExitSpecMode` runs a preflight review, starts a run, and validates `Covers` + `Verify/Pass/Evidence/Report`; `SpecSubmitForReview` requires an acceptance report; verifier standard; `spec-goal` display. Plan mode gets the same preflight before plan approval.
- `docs/en|zh/reference/slash-commands.md`: `/spec on|off|resume`; `off` cancels the run, `resume` continues a blocked run only after the blocker is cleared.
- Config reference for `spec.run.*`; mention `verification.md` and the frozen contract.
- Acceptance: docs build; bilingual keys; no stale “ExitSpecMode ends spec mode” statement.

## Phase 5 — Mode separation, goal, and plan preflight

### T5.1 Mode mutex

- `runSwitchTo` rejects other review modes while a run is implementing/verifying.
- `SpecModeEnter` pauses an active goal; active goal during a spec run is paused with `spec-goal active`.
- Acceptance: tests for switch refusal, goal pause on spec entry, goal pause during a run; `/goal` snapshot never contains spec-goal.

### T5.2 Goal tool guard

- `CreateGoal` / resume goal while spec run active returns a clear refusal (or is immediately paused with the same reason).
- Acceptance: tool test; goal remains resumable after spec completes/cancels.

### T5.3 Plan preflight

- `ExitPlanModeTool.resolveExecution` runs the shared draft review and attaches the verdict to the plan display; `ExitPlanModeReview.requestApproval` refuses the dialog on blocking findings; `ExitPlanModeTool.execution` refuses in auto mode.
- Bind the verdict to the plan text hash; attach the review summary to the plan approval display.
- Acceptance: blocking plan findings prevent approval; a passing review attaches the summary; editing the plan invalidates the verdict and forces re-review; auto mode cannot bypass it.

## Phase 6 — Verification

### T6.1 Unit and integration tests

- `bun test --isolate test/features/spec` covers state, guard, preflight, approval, acceptance lint, continuation, reminder handoff, resume, submit/report coverage, verifier parsing, report rendering, recovery, fork, undo.
- Fake loop + fake verifier end-to-end: approve → fail → continue → pass → complete.
- Acceptance: all spec tests pass; a spec missing `Covers` or `Verify/Pass/Evidence/Report` is rejected at approval; a blocking preflight prevents approval; a submit missing a task claim is rejected.

### T6.2 Real verifier smoke test

- A tiny spec in `.tmp/` (requirements + design + tasks with one runnable acceptance) runs through a real `spec-verifier` subagent; report includes the command output.
- Acceptance: manual/opt-in e2e (`KIMI_SPEC_E2E=1`) passes; no network dependency.

### T6.3 Gates

```sh
(cd packages/agent-core-v2 && bun test --isolate test/features/spec)
bun run test --package=agent-core-v2
bun run test --package=kap-server
bun run typecheck
bun run check:lint
bun run check:no-comments
bun run check:prompt-ownership
```

- Acceptance: all commands pass; `git status` contains no scratch files.