---
"@moonshot-ai/kap-server": patch
---

`POST /api/v1/config` deletes `secondary_model` keys and pool entries sent as `null` and merges the rest, instead of only accepting `null` for the whole section, and states this in the endpoint description. `PUT /api/v1/providers/{provider_id}`, `DELETE /api/v1/providers/{provider_id}`, and remote host provider sync now migrate or prune matching `[secondary_model]` entries (clearing the section when no candidates remain) instead of leaving stale references on disk. A `secondary_model.defaultEffort` sent by an older client is dropped instead of written to `config.toml`.
