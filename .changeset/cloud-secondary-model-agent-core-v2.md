---
"@moonshot-ai/agent-core-v2": minor
---

Add a cloud-provided default subagent model pool from the `secondary_model` client config for signed-in Kimi Code users when `[secondary_model]` is not configured, resolving only managed Kimi models allowed by managed policy and falling back to inheriting the caller's model otherwise. Resetting `[secondary_model]` through config writes dismisses the current cloud config version until a newer version is published. Add `KimiCodeClientConfig.peek()` for synchronous reads of the held client config value.
