---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
"@moonshot-ai/klient": minor
"kimi-code-app": minor
---

Add dynamic in-memory plugin model provider registration (`"providers:register"` scope and `ctx.providers.register / unregister`) with per-effort wire model mapping (`effortWireModels`) and a built-in zero-dependency ACP v1 turn runner (`AcpTurnRunnerService`) for `transport.kind === 'acp'` providers.
