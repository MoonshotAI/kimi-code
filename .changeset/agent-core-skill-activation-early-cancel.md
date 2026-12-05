---
"@moonshot-ai/agent-core-v2": patch
---

`IAgentSkillService.activate` now accepts a cancel for its prompt id while the activation is still being prepared, and resolves to `undefined` instead of throwing `TURN_AGENT_BUSY` when its prompt is cancelled before the turn starts.
