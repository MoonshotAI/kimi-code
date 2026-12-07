---
"@moonshot-ai/kap-server": patch
---

`POST /api/v1/config` now saves `permission.dangerous_command_guard` to config.toml; the new value used to apply only until the server restarted or reloaded config.toml.
