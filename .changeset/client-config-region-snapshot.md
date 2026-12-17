---
"@moonshot-ai/kimi-code-account": patch
"@moonshot-ai/kimi-code-product": patch
---

Read the region once per cached named client configuration lookup, so switching regions while a lookup is in flight can no longer fetch from one region and cache the result under another region's entry.
