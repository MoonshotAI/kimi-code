---
"@moonshot-ai/agent-core-v2": patch
---

Resolve a pool-bound subagent's thinking effort only from the `[secondary_model]` configuration and the bound model's own default effort, so the global `[thinking]` section (`enabled` and `effort`) no longer applies to pool models and a blank configured effort counts as unset; an unsupported configured effort is rejected when binding a pool model, so a mid-session config edit fails the spawn.
