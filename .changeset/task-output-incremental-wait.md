---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kimi-code": minor
"kimi-code-app": minor
---

Add blocking wait and incremental output to `TaskOutput`. `TaskOutput` accepts an optional `timeout` (`0`–`1500` seconds, default `0`, hard cap 25 minutes): `timeout=0` with `task_id` returns an immediate snapshot, while a positive `timeout` waits inside the current turn for a specific task or any running background task until completion, timeout, or steering (without stopping the task). Every call with `task_id` returns incremental `[new_output]` (capped at a 32 KiB tail on first read) plus up to 20 lines of `[old_output]` context, aligned to UTF-8 character boundaries, with omitted byte counts and `output_path` for full-log paging. TUI, Desktop, and Web render `TaskOutput` waiting, snapshot, timeout, and interrupted states, and queued input auto-steers during a blocking `TaskOutput` wait.
