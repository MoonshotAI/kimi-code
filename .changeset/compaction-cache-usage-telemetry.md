---
"@moonshot-ai/agent-core-v2": patch
---

Emit a `llm_request_usage` telemetry event for every measured LLM request with token usage, request gap, and context-mutation attribution, and add trigger kind, idle interval, strip strategy, and model context window to compaction telemetry events.
