---
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
'kimi-code': patch
---

Send images the agent reads at higher quality (up to 500 KB each instead of 256 KB) and give transparent images a white background instead of a black one; with providers that do not support image upload, older images are dropped from requests sooner, and `[image] read_byte_budget = 262144` restores the previous limit.
