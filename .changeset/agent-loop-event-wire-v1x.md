---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
---

Publish `AgentLoopEvent` (`agent.loop.event`) 1:1 in causal order without the `committed` turn payload, add the pure-leaf `@moonshot-ai/agent-core-v2/wire/v1x` decoder for 1.x session restore, and expose non-destructive `SessionRequestAttributionService.turnSummary`. Core now records aborts requested during `turn.ending` on `turn.ended` and counts uncommitted non-remind `turn.pending` inputs toward `continuation: 'turn'`.
