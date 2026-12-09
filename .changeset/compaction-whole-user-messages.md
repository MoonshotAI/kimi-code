---
"@moonshot-ai/agent-core-v2": patch
---

Keep user messages verbatim across context compaction: when total user input exceeds the retention budget, messages that do not fit whole in the head or tail budget are omitted and covered by the summary instead of being truncated in place. When context overflow shrinks the summary request, user messages excluded from that request take priority in the retention budget, and omission notes state when dropped messages were never summarized or when no older messages were kept.
