---
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Move the v1 turn event projector into `node-sdk` on top of `AgentLoopEvent.turn` facts, delete the engine's legacy `legacyTurnEventProjector`, `turnEvents`, and `events` modules, and keep cancelled turns from emitting pre-gate v1 frames or stale `replyModel`.
