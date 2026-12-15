---
'@moonshot-ai/agent-core-v2': patch
---

Check the skill catalog against the last injected reminder before each model step instead of injecting on every catalog change event, so transient catalog churn between steps produces no skill reminders.
