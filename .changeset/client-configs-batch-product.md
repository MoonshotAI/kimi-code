---
"@moonshot-ai/kimi-code-product": minor
---

Add a shared `client-configs` registry for `model_switch_confirm`, `effort_switch_confirm`, `recommended_effort`, `estimated_cache_duration`, and `client_upgrade_policy`, with per-name schemas, cache policies, and `getClientConfig` / `getClientConfigs` / `peekClientConfig` helpers. The schemas, parsers, `matchModelSwitchRule`, and `matchEffortSwitchRule` are also exported from the browser-safe `./client-configs/common` entry point.
