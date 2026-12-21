---
"@moonshot-ai/core": patch
---

Count Chat Completions cache writes, including gateway-reported cache creation tokens, and DeepSeek cache hits separately from ordinary input, and stop ordinary input from going negative when a gateway reports prompt tokens without the cached part.
