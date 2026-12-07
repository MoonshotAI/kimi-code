Submit the implemented spec for independent verification.

## When to use

Only during a spec-goal run, after you believe every requirement and every task's acceptance criteria are met. This is a completion request, not a self-certification: the runtime spawns a fresh read-only verifier that re-runs the checks and inspects the repository.

## What to include

The `acceptanceReport` must cover every task id in the frozen `tasks.md`. For each task, include:

- the command or steps you actually ran;
- the actual result (exit code, output excerpt, observed state);
- the evidence (output, `file:line`, screenshot or artifact path).

Missing a task id or leaving a `done` claim without evidence is rejected. The verifier will not trust this report; unsupported claims count as not done.

## After the call

- Passed: the spec-goal completes and spec mode exits. Write a concise final summary.
- Failed: the findings return to you; fix them and submit again. The runtime continues automatically.
- Verification unavailable: the run is blocked; `/spec resume` can continue after the blocker is cleared.