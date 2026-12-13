---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/acp-server': patch
---

Compose app, session, and agent services through explicit per-domain modules, default features, and built-in tool lists declared at the application root instead of module-level global registries, support passing constructor arguments via SyncDescriptor in scoped and feature registrations, and let session hosts override scoped services per session container.
