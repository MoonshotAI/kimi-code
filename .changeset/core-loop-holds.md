---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
---

Add first-class quiescence and history holds, startup scheduling gates, and event-driven quiesce-and-close in the core loop actor, route all inputs into the core mailbox, and allow held loops with only pending reminders to quiesce immediately.
