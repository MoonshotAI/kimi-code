---
"@moonshot-ai/kap-server": patch
---

Read and write the registry key for providers imported from a custom registry: `GET /providers/{provider_id}` returns the registry key, `PUT /providers/{provider_id}` stores a submitted key on the registry and copies it onto every provider of that registry, and rejects changes to the registry-owned `type`, `base_url`, `new_id` and model ids, and `GET /config` reports registry providers' credential state without exposing the `provider_registries` section.
