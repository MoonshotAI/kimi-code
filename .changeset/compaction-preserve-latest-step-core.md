---
"@moonshot-ai/agent-core-v2": patch
---

Preserve the most recent closed assistant step and its tool results verbatim after full compaction summaries under `head-tail-v2` when it fits within the post-compaction budget alongside pinned user context. Carry active dynamic tool declarations required by preserved tool calls across the cut, clear invalidated thinking signatures on retained pre-compaction messages while keeping plaintext reasoning (OpenAI Responses keeps plaintext `reasoning_text` items and omits summary-only reasoning items that carry no `encrypted_content`), and fall back to summarizing that step with stubbed tool results when it exceeds the budget, overflows, or remains unfinished.
