---
"@moonshot-ai/kimi-code-sdk": patch
---

Add `dangerousCommandGuard` to the permission config types: reading config.toml now returns `[permission] dangerous_command_guard`, setting it through the harness config persists across restarts, and a non-boolean value now makes the permission section invalid, as it already was for the engine.
