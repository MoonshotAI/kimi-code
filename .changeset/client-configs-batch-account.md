---
"@moonshot-ai/kimi-code-account": minor
---

Add `ClientConfigClient.getMany`, `fetchClientConfigs`, `requestClientConfigs`, and `resolveClientConfigsBaseUrl` to fetch several `client_configs` entries in one `POST /client_configs/batch` request, with per-entry `none`, `memory`, and `disk` cache policies, `refresh` queries, in-flight request deduplication, custom headers, and isolated caller abort signals.
