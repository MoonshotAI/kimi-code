---
"@moonshot-ai/core": patch
---

Expose first-hand turn lifecycle facts on `LoopState.turn` (replacing `announced` with `starting`), tag `prompt.steered` with `activeTurnId`, and unify turn lifecycle so every activated turn emits `turn.started`/`turn.resumed` and `turn.ended` (removing `turn.retracted`, `prompt.canceled.startingTurnId`, and `turn.started.startBlocked`).
