---
"@moonshot-ai/kimi-code": patch
---

Agent-triggered hooks such as `PreToolUse` and `Stop` now receive `agent_id` in their stdin JSON (`"main"` for the main agent, or the subagent's ID), so scripts can tell concurrent agents apart in the same session.
