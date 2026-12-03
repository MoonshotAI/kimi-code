---
"@moonshot-ai/kap-server": patch
---

`POST /api/v1/config` merge-patches `secondary_model`, deleting individual keys, pool entries, or the whole section when sent as `null`, and drops `secondary_model.defaultEffort` from older clients instead of writing it to `config.toml`. Updating or deleting a provider through `PUT` or `DELETE /api/v1/providers/{provider_id}`, or syncing remote host providers, now migrates or prunes matching `[secondary_model]` entries.
