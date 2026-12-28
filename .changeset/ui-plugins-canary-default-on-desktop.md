---
"kimi-code-app": patch
---

Enable UI Extensions (`ui_plugins`) by default on Canary and Preview builds, remove its toggle from Settings > Lab, add a Canary-only features section in the Canary capsule menu to inspect and temporarily toggle Canary-gated features, and keep UI extensions disabled on Stable builds even if enabled in `config.toml` (set `KIMI_CODE_EXPERIMENTAL_UI_PLUGINS=1` to opt in on Stable).
