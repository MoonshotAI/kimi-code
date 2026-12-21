---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Deliver available subagent types (name, description, and when-to-use guidance) through a step-boundary `<system-reminder>` instead of the frozen `Agent` tool description, omit per-role tool listings, refresh the listing on role additions, removals, and same-name description edits as well as after context compaction, and retire the old subagent change-notifier delta path while keeping persisted snapshot records replayable.
