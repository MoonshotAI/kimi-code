---
'@moonshot-ai/kap-server': minor
---

Serve the per-agent prompt queue with idempotent PUT /sessions/{id}/prompts/{prompt_id} submissions (optional queue/steer delivery and accepted_as/turn_id receipts), queue move/abort routes, a prompt-only WebSocket queue frame with canceled_prompt_ids for withdrawn prompts, and pending_compaction on WebSocket agent frames. POST :compact now schedules a turn-boundary compaction while busy and returns accepted_as and prompt_id, supports cancelling scheduled or running compactions via /prompts/{id}:abort or :cancel, and rejects undo, fork, and reload with 40901 while a compaction is scheduled or running. POST /sessions/{id}/prompts keeps its existing behavior and is marked deprecated in favor of PUT.
