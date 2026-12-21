---
"@moonshot-ai/core": patch
---

Count Chat Completions cache reads, cache writes, and ordinary input so that they add up to the provider's `total_tokens`, including DeepSeek cache hits, Kimi cache writes, and gateways such as LiteLLM and Portkey that report some cache tokens outside `prompt_tokens`. Estimate input locally when a response omits `prompt_tokens`, and ignore `null` cache counts.
