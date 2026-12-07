---
"@moonshot-ai/kimi-code": patch
---

Drop the oldest media from a request that exceeds the request byte budget before sending it. Set `[llm_requester] request_byte_budget` or `KIMI_LLM_REQUEST_BYTE_BUDGET` to change the 32 MiB default.
