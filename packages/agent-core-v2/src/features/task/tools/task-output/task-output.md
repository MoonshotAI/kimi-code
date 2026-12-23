Read incremental output of a background task, or wait for background tasks to finish inside the current turn.

Use when your next step genuinely needs a running task's output or completion. Otherwise rely on automatic completion notifications instead of polling or waiting right after dispatching work.

- `timeout` (seconds, `0`-`1500`, hard cap 25 min, default `0`): `0` returns an immediate snapshot (requires `task_id`); a positive value waits until completion or timeout (not an error). Omit `task_id` with `timeout > 0` to wait for any currently running task.
- Calls with `task_id` return `[old_output]` (up to 20 lines of already-seen context) and `[new_output]` (bytes since your last read; first read returns the last 32 KiB). Use `Read` on `output_path` for earlier history.
- Interrupting a wait (e.g. new user input) never stops tasks. Prefer other work over repeated waits, which keep the user waiting.
