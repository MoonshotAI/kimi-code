# Spec revision proposal (apply after reopening spec mode)

Status: the frozen spec cannot pass as written. This is the delta to apply to `requirements.md` / `design.md` / `tasks.md`; the frozen files themselves were not edited.

## R1.3 — make the target satisfiable and internally consistent

- Replace the W1b hard target with: "W1b >=15%, **or** a profile-backed ceiling explicitly approved by the user; the ceiling is reported in R1.5/T5.4 and is not silently waived."
- Reconcile the two-gate rule with the task-level ceilings: "At least two of W2/W3/W4/W6 >=1.5x. A gate that uses the T1.3/T1.4 profile-backed ceiling does not count toward the two. If fewer than two remain, the spec may close only with an explicit user-approved deviation recorded in `decisions.md`; otherwise T1.6/T5.2 fail and T5.4 marks R1.3 unmet."
- Add a noise-retest clause for sub-ms labels (W2/W3/W5): 3 repetitions on the same machine/command, median-of-medians; only a retest may classify a >5% delta as noise.

## R1.1 — enforce the W6 workload at creation time

- Move the "W6 >=10 MB and >=50,000 events" check into T0.4b's acceptance (and T1.1's bench check), not only into T5.2. The current bench was enlarged only after the verifier found it.

## T1.x — feasibility before hard numbers

- Add **T1.0 feasibility spike** before the hard targets: profile the `doctor config` import graph, W2-W6 headroom, and the Phase 2/3 sample size. The T1.2/T1.3/T1.4 targets become conditional on the spike; if the profile shows the engine root is a deliberate config-section registration, T1.2's target is a ceiling or an explicit engine-refactor task, not 15% by assertion.
- Add **T1.2b engine config-only entry (optional, user-authorized)**: new `./config` subpath, `check-import-boundaries` rule, root-vs-config-only parity tests, export-surface diff, doctor startup measurement. Only if the user wants 15% rather than the ceiling.
- T1.2 immediate-before: require a fresh run immediately before the edit plus a timestamp/hash artifact; copying the T0.5 baseline is not acceptable.
- T1.3/T1.4 typecheck acceptance: "no new type errors vs T0.3; the pre-existing remote-control TS2367 is allowed and must be named." Do not write a task-level "exit 0" that contradicts the T0.3 baseline.

## Phase 2 — bounded pilot instead of a multi-week ledger

- Split into a pilot: top N Tier A candidates (e.g. 20) + one package batch, with the full ledger/deletion as a follow-up spec; the 50% as a feasibility report, not a gate.
- Keep the per-file hash/user-state checks and the export-surface diff; they are good.

## Phase 3 — bounded surfaces

- Split: S1/S4 + one additional surface with the full D1-D9 matrix and >=3 adversarial tests; the remaining surfaces as a coverage plan/backlog; "all edge cases" as a report, not a gate.

## Evidence contracts to script / fixture

- T2.1 fixture: `.js`-suffixed TS import (the current analyzer passed its 13 fixtures but misclassified 78 real files until fixed).
- T4.1 fixture: nested `apps/vis/server` and `apps/vis/web` workspaces.
- T0.4b/T1.1: W6 workload >=10MB/>=50k events.
- T1.2/T1.5: immediate-before timestamp/hash; final artifacts required by T5.2.
- W2/W3/W5: noise-retest protocol.

## Task acceptance alignment

- T1.3/T1.4/T4.1/T5.2 must reference the T0.3 baseline exceptions and any user-approved deviations; no task-level "exit 0" that contradicts the baseline.
- R2.5/R3.5 keep the honest reporting: the 50% and "all" are not pass/fail gates; the measured gap is reported.

## What this buys

- The spec becomes satisfiable: W4 9.87x is a real win; W1b is a documented ceiling (or an explicit engine task); W2/W3 ceilings are allowed and consistent with R1.3; Phase 2/3 are bounded deliverables instead of an open-ended program.
- If the user wants the 15% instead of the ceiling, T1.2b is the authorized path, with parity tests and a startup gate.
