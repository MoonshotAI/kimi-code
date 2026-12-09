---
"@moonshot-ai/agent-core-v2": patch
---

Keep user messages verbatim across context compaction: when total user input exceeds the retention budget, messages that do not fit whole in the head or tail budget are omitted and covered by the summary instead of being truncated in place, and the omission note no longer refers to older messages above it when none were kept.
