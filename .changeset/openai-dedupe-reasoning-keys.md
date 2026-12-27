---
"@moonshot-ai/core": patch
---

Deduplicate simultaneous reasoning string fields (such as `reasoning_content` and `reasoning`) per stream in the OpenAI protocol decoder so each chunk emits a single thinking delta.
