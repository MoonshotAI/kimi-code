---
"@moonshot-ai/agent-core-v2": patch
---

Combine simultaneous tool parameter updates into a single `tool_update_pending` reminder instead of emitting one reminder per tool, and fold notified signatures from visible history so resuming, undoing, or compacting a session does not repeat reminders the model can already see.
