---
"@moonshot-ai/core": patch
---

Treat HTTP 404 from Kimi file status lookups as a definitive upload failure in `kimiFiles.hasFailed` so cached `ms://` media references recover from local media, while keeping auth, rate-limit, server, and network errors inconclusive.
