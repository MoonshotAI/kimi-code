---
"@moonshot-ai/kimi-code": patch
---

On macOS and Linux, stop processes that commands started with `&` or `nohup` when you close the session or exit. Reloading the session keeps them running. Set `keep_alive_on_exit = true` under `[task]` to keep them running.
