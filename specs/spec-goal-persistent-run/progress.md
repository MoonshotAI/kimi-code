# Progress

## Implemented

- `specRunKey` durable state and events: preflight, started, turn started, submitted, verified, completed, blocked, resumed, cancelled, verification error, recovered.
- Acceptance lint (`Covers` + `Verify` / `Pass` / `Evidence` / `Report`) at `ExitSpecMode`.
- Independent draft preflight (`draft-reviewer`, Read/Glob/Grep) for both spec and plan approval.
- `prepareApproval` / synchronous `approve`; approval keeps spec mode active and dispatches `SpecRunStarted`.
- Frozen contract: phase-aware guard, runtime report files are read-only, hash check before continuation and verification.
- `AgentSpecRunService`: automatic continuation, run reminder, `SpecSubmitForReview`, verification round/turn budgets, block/complete/resume/discard, verifier error retry threshold.
- Restore/fork/undo: restore resumes implementing or re-drives verifying; fork cancels the run in the fork; undo cancels an orphan run.
- Mode separation: other review modes are refused during a run; entering spec pauses an active goal; creating/resuming a goal during a run is refused; a goal turning active during a run is paused.
- `spec-verifier` profile and service (Read/Glob/Grep/Bash), strict JSON verdict, one format-repair retry, tracked-workspace integrity, requirement/task id coverage validation, `verification.md` + blob snapshot.
- Config section `spec.run` (`maxTurns`, `maxVerificationRounds`, `verifierTimeoutMs`, `maxConsecutiveVerifierErrors`).
- TUI `spec-goal:<phase>` footer, `specGoal` status handling, preflight summary in spec/plan approval dialogs.
- TUI `/spec resume` and blocked-run discard via `/spec off`; SDK session `resumeSpec()` / `discardSpec()`.
- KAP agent state/status `spec_goal`; GET `/spec` returns `run`; POST `/sessions/{id}/spec::resume`.
- Desktop `/spec status` shows the spec-goal phase/round; `/spec resume` calls the new app-core API.
- Bilingual tool, slash-command, and desktop command docs/locales updated.
- Default profile now exposes `SpecSubmitForReview` and allows the internal `draft-reviewer` / `spec-verifier` subagents; without this the real preflight/verifier spawns failed with a delegation-allowlist error.
- Changeset: `.changeset/spec-goal-persistent-run.md`.

## End-to-end

- Passed with **MiniMax Token Plan/MiniMax-M3.1-Flash** on a minimal spec: EnterSpecMode → draft preflight → auto approval → automatic implementation → `SpecSubmitForReview` → fresh `spec-verifier` → `complete`. `verification.md` round 1 recorded the per-requirement/task evidence and the frozen hash check.
- The run exposed and drove fixes for: the default profile missing `SpecSubmitForReview` and the internal reviewer profiles, the verifier prompt biasing task ids away from the frozen documents, draft-reviewer malformed JSON (now one repair retry + tolerant findings), and the `Report:` wording (it describes the verifier's generated section, not a file the implementer edits).

## Pending

- A user-visible web view for `spec_goal`; the app-client store now exposes `specGoal`, but no view renders it yet.
- Test-weakening detection remains prompt-level; the runtime does not parse test diffs.

## Notes

- The implementer acceptance report is a Markdown string that must mention every task id, not the structured `claims` array in the earlier design; the spec docs are synced.
- `SPEC_ALL_FILES` remains the four user-authored files; generated files use `SPEC_CLEANUP_FILES`.
- Tests: spec 78 pass, profile 7 pass, plan 118 pass, mode mutex 46 pass, TUI 42 pass, node-sdk 8 pass, kap-server 8 pass; typecheck passes except the pre-existing `remote-control` test errors. The goal suite has one pre-existing subagent-continuation failure that reproduces without these changes.