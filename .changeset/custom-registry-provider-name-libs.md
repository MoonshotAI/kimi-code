---
"@moonshot-ai/kimi-code-account": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Store a custom registry (api.json) provider's `name` as its display name when none is set and it differs from the provider id, keep a display name reset to the provider id across registry refreshes, and publish a catalog-changed event when a refresh updates provider configuration without adding or removing models.
