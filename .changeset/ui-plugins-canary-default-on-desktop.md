---
"kimi-code-app": patch
---

Enable UI Extensions (`ui_plugins`) by default in Canary and Preview builds while hiding the Settings > Lab > UI Extensions toggle and disabling UI extensions on Stable builds even if enabled in `config.toml`; set `KIMI_CODE_EXPERIMENTAL_UI_PLUGINS=1` to opt in on Stable.
