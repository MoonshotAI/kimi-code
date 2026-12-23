---
"@moonshot-ai/agent-core-v2": patch
---

Preserve the most recent closed assistant step and its tool results verbatim after full compaction summaries when it fits within the post-compaction budget. Carry active dynamic tool declarations required by preserved tool calls across the cut, strip invalidated thinking signatures on prefix-bound Anthropic models, recover from thinking signature 400 errors, and fall back to summarizing that step with stubbed tool results when it exceeds the budget or remains unfinished.
