---
"@moonshot-ai/kimi-code": patch
---

Stop retrying exhausted Kimi usage quotas on Anthropic-protocol requests, report Kimi engine overload separately from rate limits, and retry Kimi concurrent-request limits instead of reporting them as authentication failures.
