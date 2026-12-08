---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/kimi-code-product': patch
---

Persist loop journal records through the event dispatcher, replay late state and fold subscribers from the in-memory replica in a single batched draft, and remove unused state blob codec and mutable replay branches.
