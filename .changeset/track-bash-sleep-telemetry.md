---
"@moonshot-ai/agent-core-v2": patch
---

Emit `bash_command_executed` telemetry when a Bash command containing `sleep` or a no-op-only command such as `true` settles execution, reporting `nonsense_kind` (`raw_sleep`, `no_output`, `noop_only`, or `sleep_with_output`), `sleep_seconds`, `run_in_background`, and non-empty `output_content` (truncated to 8000 characters) without sending the raw command string.
