List background tasks with status, task IDs for `TaskOutput`, human-readable `Wall time`, ISO `started_at`/`ended_at`, and `output_size_bytes`. When more tasks exist than `limit`, a `note:` reports the total count.

After context compaction, or whenever unsure which tasks are running, call TaskList instead of guessing IDs. With `active_only=false`, `lost` tasks from previous processes may appear; treat them as terminated.

This tool is read-only and safe in plan mode; it does not return task output.
