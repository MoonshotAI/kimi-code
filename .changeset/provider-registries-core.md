---
"@moonshot-ai/agent-core-v2": minor
---

Add the `provider_registries` config section and resolve the credential of a provider with `registry` from that registry, ignoring the key copy kept on the provider for older versions, invalidating cached models of every provider of a registry when its key changes. Custom registry imports reuse the registry of the same URL, and legacy providers that still carry a `source` blob are migrated to provider registries before every refresh and import.
