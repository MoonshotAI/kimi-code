---
"@moonshot-ai/agent-core-v2": patch
---

Check only the token and time budgets when a step's usage is recorded, so a goal keeps working through its last budgeted turn and can be completed in it; the turn budget is applied when that turn ends.
