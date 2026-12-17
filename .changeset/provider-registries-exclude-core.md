---
"@moonshot-ai/agent-core-v2": patch
---

Add the optional `exclude` list to provider registries, clear it when the registry URL is imported again, and report the owning registry (`id`, `url`, `excluded`) on provider catalog items.
