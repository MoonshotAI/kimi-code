---
"@moonshot-ai/core": patch
---

Count `prompt_tokens_details.cache_write_tokens` reported by Chat Completions providers as cache writes and subtract it from uncached input, instead of counting cache writes as uncached input.
