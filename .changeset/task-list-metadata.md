---
"@moonshot-ai/agent-core-v2": patch
---

Polish `TaskList` and task record metadata: render human-readable durations (`3.0s` / `45s` / `3m 05s` / `1h 02m`), include ISO `started_at` / `ended_at` timestamps and `output_size_bytes`, filter internal fields (`detached`, `parentToolCallId`, `toolCallId`, `terminalNotificationSuppressed`, `resumeReminded`, `durationMs`) and null values, and show `note: Showing X of Y tasks` when results are truncated by `limit`.
