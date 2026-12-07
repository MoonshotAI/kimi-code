---
'@moonshot-ai/agent-core-v2': patch
---

Replace persisted token-counting anchors with a stateless history projection, cut compaction before the latest usage-anchored assistant message, and refresh its retained input usage from the compacted prefix while persisting anchorInputTokens for deterministic replay.
