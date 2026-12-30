---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/acp-server': patch
'@moonshot-ai/kimi-code-sdk': patch
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
---

Anchor busy/cancel state on `turn.starting`, `loop.onDidChangeState`, and `turn.ended`, anchor downstream turn settlement on `step.started`, and remove `AgentLoopEvent.turn`, `LoopState.lastTurn`, and the `LoopTurn` gate flags while leaving 1.x persistence unchanged.
