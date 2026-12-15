---
"@moonshot-ai/core": patch
---

Decode `response.reasoning_text.delta` events and reasoning-item `content` fields in the OpenAI Responses protocol so raw model reasoning streams as thinking content instead of being dropped, alongside the existing `reasoning_summary_text` handling.
