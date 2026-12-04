---
"@moonshot-ai/agent-core-v2": patch
---

Persist `[permission] dangerous_command_guard` when the permission section is written through the config API; the new value used to apply only until restart, and the old value in config.toml came back.
