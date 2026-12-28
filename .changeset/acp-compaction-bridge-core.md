---
"@moonshot-ai/agent-core-v2": patch
---

Run request policies, retries, and validators for ACP-backed models, reject tool permissions individually during isolated compaction instead of cancelling the prompt turn, honor compaction stop reasons, reset external ACP sessions and drop stale tool queues after compaction or undo, and refuse to apply empty or invalid compaction summaries.
