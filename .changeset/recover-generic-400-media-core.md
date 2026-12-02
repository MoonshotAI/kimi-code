---
"@moonshot-ai/core": patch
---

Retry once with media replaced by text placeholders when a request carrying image, video, or audio parts receives a non-retryable generic HTTP 400, while leaving auth, rate-limit, context-overflow, request-structure, and non-media parameter or schema errors untouched.
