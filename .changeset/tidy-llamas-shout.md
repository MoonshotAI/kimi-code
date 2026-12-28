---
"@moonshot-ai/core": patch
---

Expose first-hand turn lifecycle facts on `LoopState.turn`, tag `prompt.steered` with `activeTurnId`, and emit volatile in-memory `turn.retracted` when an unannounced turn aborts during `turn.starting`.
