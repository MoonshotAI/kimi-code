---
"@moonshot-ai/kimi-code-product": minor
---

Add the `resource-configs` module: a shared pipeline that fetches a named `resource_configs` entry, filters its items by version, system, time window, `kfc_audience` and display frequency, picks one item per the config definition, and records shown items under `cache/resource-configs/<client>/<name>.json`. Includes the `client_banner` definition used by the CLI startup banner.
