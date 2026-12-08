---
'@moonshot-ai/agent-core-v2': patch
---

Replace persisted token-counting anchors with a stateless history projection, and trigger and budget automatic compaction from the latest assistant token usage while summarizing history through that assistant message's closed exchange.
