---
"@moonshot-ai/core": patch
---

Classify a Kimi 403 response that reports a used-up usage limit as `quota_exhausted` instead of `auth`. Other 403 responses keep the `auth` kind.
