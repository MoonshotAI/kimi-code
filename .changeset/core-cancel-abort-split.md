---
'@moonshot-ai/core': patch
---

Separate queue cancellation from turn interruption: `Loop.cancel(promptId)` now strictly removes queued mailbox entries (dropping the `includeStarting` option), while `Loop.abort` withdraws uncommitted pending inputs on user cancellation—emitting `prompt.canceled` with `startingTurnId` and quietly retracting unannounced turns, or closing announced turns with `turn.ended(aborted)`—while non-user interruptions still restore unconsumed inputs to the inbox. Additionally, `loopProjection()` no longer records the historical fallback `message` echoed on `continue` turns as an unconsumed trigger in `unfinished`, preventing crash recovery from re-queueing an already-consumed user prompt.
