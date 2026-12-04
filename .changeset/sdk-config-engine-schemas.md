---
"@moonshot-ai/kimi-code-sdk": patch
---

Read and write hooks, model `protocol` and `loop_control` in config.toml with the engine's definitions: hooks on the `UserPromptQueued`, `TurnStarted`, `SessionHeartbeat` and `TaskStarted` events and models with `protocol = "google-genai"` are now accepted and listed in plugin info, `loopControl.maxRetriesPerStep` is replaced by `maxAttemptsPerStep`, and the deprecated `max_retries_per_step` and `max_steps_per_run` keys are no longer read as live values or copied to `max_steps_per_turn` when the file is written back.
