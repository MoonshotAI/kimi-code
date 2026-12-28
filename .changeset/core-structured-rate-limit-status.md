---
"@moonshot-ai/core": patch
---

Classify structured rate-limit error codes before HTTP status codes so Chat Completions and Responses rate-limit rejections on HTTP 401 and 403 are treated as retryable rate limits instead of authentication errors, preserving the upstream code on non-stream responses.
