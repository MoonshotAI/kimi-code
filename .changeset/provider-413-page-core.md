---
"@moonshot-ai/core": patch
---

Classify an HTTP 413 whose body is not JSON by its text, as already happens for a JSON body. An HTML or plain-text "request entity too large" answer now yields the `request_too_large` kind, so media recovery resends the request with fewer images, and one that reports an exceeded context length yields `context_overflow`, so the conversation is compacted and the request resent. Affects the OpenAI, OpenAI Responses, Kimi, and Anthropic protocols.
