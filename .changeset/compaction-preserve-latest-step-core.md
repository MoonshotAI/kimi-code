---
"@moonshot-ai/agent-core-v2": patch
---

Preserve the most recent closed assistant step and its tool results verbatim after full compaction summaries when it fits within the post-compaction budget, mark the preserved tail in the summary text, and fall back to summarizing that step with stubbed tool results when it is oversized, unfinished, or repeated overflow compactions still exceed the context window.
