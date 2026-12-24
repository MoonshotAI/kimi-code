---
"@moonshot-ai/kap-server": minor
---

Add the hidden first-party `POST /api/v1/client-configs/batch` route and serve all `/client-configs` routes by forwarding to `@moonshot-ai/kimi-code-product`'s client-configs registry without caching.
