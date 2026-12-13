---
"@moonshot-ai/agent-core-v2": patch
---

Always retain the first user message verbatim at the start of the compacted context regardless of its size or the post-compaction budget, keeping the original request and the leading prompt prefix stable across compactions; later user messages are retained whole within budget or omitted whole for the summary instead of being truncated in place.
