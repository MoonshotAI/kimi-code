---
"@moonshot-ai/agent-core-v2": patch
---

Collect legacy `register` and fold-based `registerState` reminders concurrently in `AgentReminderService` and emit them through a single `step.starting` append channel in a hardcoded variant order: reusable plugin/project context and catalogs first, then directory- and day-scoped environment facts, active modes and goals, and finally tool disclosures, corrections, and usage nudges ahead of mailbox event notifications.
