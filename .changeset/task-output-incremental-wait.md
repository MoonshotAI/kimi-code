---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kimi-code": minor
"kimi-code-app": minor
---

Merge `WaitFor` into the always-available `TaskOutput` tool and remove the `wait_for` experimental flag and Lab toggle. `TaskOutput` accepts an optional `timeout` (`0`–`1500` seconds, default `0`): `timeout=0` with `task_id` returns an immediate snapshot, while a positive `timeout` waits in the current turn for a specific task or any running background task until completion, timeout, or steering. Calls with `task_id` now return incremental `[new_output]` (capped at a 32 KiB tail on first read) plus up to 20 lines of `[old_output]` context, preserving UTF-8 character boundaries. `TaskList` shows human-readable durations, ISO start/end timestamps, and output sizes, and `Agent`, `AskUserQuestion`, and Tower no longer gate background execution on the task management tools. Retired built-in tools stay registered with the executor without entering the new-session tool registry: restored sessions whose initial tool set included `WaitFor` can still call it (emitting `deprecated_tool_called`), and TUI, Desktop, and Web continue to render historical `WaitFor` results.
