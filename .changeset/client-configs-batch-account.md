---
"@moonshot-ai/kimi-code-account": minor
---

Add `ClientConfigClient.getMany`, `fetchClientConfigs`, and `requestClientConfigs` to fetch several `client_configs` entries in one `POST /client_configs/batch` request, with per-entry `none` / `memory` / `disk` cache policies, `refresh` queries, in-flight request deduplication, custom headers, and caller abort signals.
