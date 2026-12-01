---
'@moonshot-ai/agent-core-v2': patch
---

Restore background task history and completion notifications from a streamed metadata pass that retains only branch switches and task records, shared across one restore generation, instead of materializing the full wire log three extra times.
