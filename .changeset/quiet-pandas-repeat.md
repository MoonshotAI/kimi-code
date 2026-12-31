---
"@moonshot-ai/agent-core-v2": patch
---

Retire the `PromptService` replica state machine in favor of Core `LoopState.turn` / `LoopState.lastTurn` facts carried on `AgentLoopEvent`, with prompt terminal tracking and observable `Prompt*` event translation folded directly into `AgentLoopService`.
