---
"@moonshot-ai/core": patch
---

Classify HTTP 403 quota / usage-limit exhaustion responses as `quota_exhausted` instead of `auth` so callers and ACP clients do not misreport quota limits as authentication failures.
