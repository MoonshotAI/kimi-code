---
"@moonshot-ai/agent-core-v2": patch
---

Combine simultaneous tool parameter updates into a single `tool_update_pending` reminder instead of emitting one reminder per tool, while keeping per-signature deduplication and post-compaction re-notification intact.
