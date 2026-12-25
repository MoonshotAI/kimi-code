---
"@moonshot-ai/agent-core-v2": patch
---

Enable the `ui_plugins` experimental flag by default on Canary, Preview, and local development builds while hiding it from the experimental feature catalog and forcing it off on Stable builds (even when `ui_plugins = true` is set in `config.toml`), unless explicitly enabled with `KIMI_CODE_EXPERIMENTAL_UI_PLUGINS=1`.
