---
"@moonshot-ai/agent-core-v2": patch
---

Reject compaction responses that attempt to call tools or emit malformed or empty `<summary>...</summary>` blocks, retry once with closed error tool results or a corrective user message while preserving the cached request prefix, unwrap outer `<summary>` tags from accepted summaries, and report `summary_chars` on compaction completion telemetry.
