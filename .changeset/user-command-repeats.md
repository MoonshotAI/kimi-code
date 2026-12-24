---
"@moonshot-ai/agent-core-v2": patch
---

Leave commands the user runs from the prompt out of the repeated tool call check, so their output no longer carries reminders meant for the model and they no longer count toward a running turn.
