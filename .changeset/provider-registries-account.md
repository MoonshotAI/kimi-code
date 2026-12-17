---
"@moonshot-ai/kimi-code-account": minor
---

Store custom registry (api.json) credentials once per provider registry: importing writes a provider registry entry with the URL and key and points every imported provider at it with `registry`, refreshing fetches each registry with its own key and only manages the providers that belong to it, providers drop the `source` blob and keep a copy of the registry key on `api_key` / `api_key_env` that every key write updates for older versions, and a registry entry that collides with a provider configured outside that registry is reported as failed instead of overwriting it.
