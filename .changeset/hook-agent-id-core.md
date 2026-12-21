---
"@moonshot-ai/agent-core-v2": patch
---

Include `agent_id` in the stdin payload of agent-scoped external hook events (`"main"` for the main agent, or the triggering subagent's own agent id), while leaving session-level hook payloads unchanged.
