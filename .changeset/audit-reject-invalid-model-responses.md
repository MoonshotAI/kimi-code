---
"@moonshot-ai/kimi-code": patch
---

Treat model responses stopped for repeated output, and streamed responses that end without a finish reason, as retryable failures instead of accepting partial output.
