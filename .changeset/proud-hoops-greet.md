---
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Read turn lifecycle facts directly from Core `LoopState.turn` / `AgentLoopEvent.turn` instead of the retired `IAgentPromptService`, preserving KAP `:wait` and SDK event projection behavior.
