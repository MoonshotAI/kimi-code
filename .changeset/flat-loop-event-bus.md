---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/acp-server": patch
"@moonshot-ai/klient": patch
"@moonshot-ai/kimi-code": patch
---

Flatten core loop events directly onto the agent event bus, retire bypass prompt bus events, and delay `turn.started` past `turn.starting` without changing external client contracts.
