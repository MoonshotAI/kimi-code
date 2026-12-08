---
'@moonshot-ai/agent-core-v2': patch
---

Serialize reclaiming a Tower protocol lock left by a dead process, so two waiters that both find the same dead holder can no longer both take the state or inbox-publication lock and overwrite each other's mission update.
