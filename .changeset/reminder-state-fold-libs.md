---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Introduce fold-based state reminders with `registerState`, step-boundary hook `order` and `StepStartingEvent.append` for in-step reminder delivery, and `turn.ending` / `Loop.setTools` primitives. Deliver available subagent types through the fold-driven `subagent_roles` `<system-reminder>` instead of the frozen `Agent` tool description, omit per-role tool listings, and retire the `subagents_change` delta notifier while keeping persisted snapshots replayable.
