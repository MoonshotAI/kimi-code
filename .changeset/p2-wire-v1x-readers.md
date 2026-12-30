---
'@moonshot-ai/kap-server': patch
'@moonshot-ai/kimi-code-sdk': patch
'@moonshot-ai/acp-server': patch
'@moonshot-ai/kimi-code': patch
---

Consume pure `AgentLoopEvent` stream events and non-destructive turn attribution summaries across ACP, SDK v2, and CLI print consumers, and flush pending KAP conversation frames before emitting the agent idle status so clients observe turn terminal frames before idle.
