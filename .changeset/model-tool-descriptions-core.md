---
"@moonshot-ai/agent-core-v2": patch
---

Save built-in tool descriptions from `model_system_prompt` rules in the optional `profile.bind.toolDescriptions` field so they survive a fork or restart before the first turn without freezing the tool list early.

Cloud `tool_descriptions` can use the same variables as the built-in tools. Bash supports `${SHELL_NAME}`, `${TIMEOUT_GUIDANCE}` and `${BACKGROUND_GUIDANCE}`. Merged Read supports `${DEFAULT_MAX_CHARS}`, `${MAX_CHARS}` and `${MAX_MEDIA_MEGABYTES}`. Standalone ReadMediaFile supports `${MAX_MEDIA_MEGABYTES}`. Append `${WINDOWS_PATH_HINT}` to Glob to include path guidance only on Windows.

Unknown variables remain literal. Empty or oversized results fall back to the local tool description.
