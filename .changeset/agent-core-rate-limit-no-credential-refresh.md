---
"@moonshot-ai/agent-core-v2": patch
---

Do not force-refresh OAuth credentials in credential recovery when a model response is classified as a rate-limit error, so rate limits follow rate-limit backoff instead.
