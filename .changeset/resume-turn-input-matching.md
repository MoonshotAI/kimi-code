---
"@moonshot-ai/agent-core-v2": patch
---

Match turn inputs using precomputed buckets instead of scanning the whole remaining pool per append, cache the loop chain by wire revision, and keep ignored legacy token-counting records from flooding restore warnings.
