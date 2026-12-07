---
'@moonshot-ai/agent-core-v2': patch
---

Run same-message tool calls in output order behind a global concurrency barrier: edits, writes, and non-read-only shell commands execute exclusively in sequence, while consecutive read-only tools and statically verified read-only shell commands run concurrently.
