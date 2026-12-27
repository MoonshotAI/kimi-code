---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/klient": patch
"@moonshot-ai/kap-server": patch
---

Add the `canary` release stage to experimental flags (exposed on `GET /api/v1/meta` `experimental_features[].stage`) and move `ui_plugins` to `canary`: enabled by default on Canary, Preview, and local development builds with config or env opt-out for testing, and forced off and omitted from the feature catalog on Stable builds (even when `ui_plugins = true` is set in `config.toml`) unless explicitly enabled with `KIMI_CODE_EXPERIMENTAL_UI_PLUGINS=1`.
