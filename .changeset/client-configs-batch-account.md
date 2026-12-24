---
"@moonshot-ai/kimi-code-account": minor
---

Add `ClientConfigClient.getMany` and `requestClientConfigs` to fetch several `client_configs` entries in one `POST /client_configs/batch` request, with per-entry `none` / `memory` / `disk` cache policies, custom headers, and caller abort signals.
