Read incremental output of a background task, or wait for background tasks to finish inside the current turn.

Use when your next step genuinely needs a running task's output or completion. Otherwise rely on automatic completion notifications instead of polling or waiting right after dispatching work.

- `timeout` (seconds, `0`-`1500`, hard cap 25 min, default `0`): `0` returns an immediate snapshot (requires `task_id`); a positive value waits until completion or timeout (not an error). Omit `task_id` with `timeout > 0` to wait for any currently running task.
- With `task_id`, `[new_output]` shows up to the last 32 KiB of new output. The first preview can include up to 20 preceding lines in `[earlier_context]`. Later reads can repeat up to 20 previously seen lines in `[old_output]`. Use `Read` on `output_path` for omitted history.
- Interrupting a wait (e.g. new user input) never stops tasks. Prefer other work over repeated waits, which keep the user waiting.
