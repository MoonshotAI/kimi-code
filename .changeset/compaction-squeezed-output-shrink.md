---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kimi-code': patch
---

Compaction now shrinks the history and retries when a window-squeezed request returns only truncated reasoning, instead of repeating the same oversized request until it fails with an empty response.
