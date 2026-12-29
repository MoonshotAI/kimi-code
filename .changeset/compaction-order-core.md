---
"@moonshot-ai/agent-core-v2": patch
---

Consolidate compaction prompts and token budgets. Track automatic compaction on the pending request so an earlier completion cannot suppress a later request in the same millisecond.
