---
'@moonshot-ai/agent-core-v2': patch
---

Shrink full-compaction history when a thinking-only response is truncated by a squeezed output budget, then retry with the larger post-shrink budget.
