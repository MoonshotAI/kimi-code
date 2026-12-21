---
"@moonshot-ai/agent-core-v2": patch
---

Read a session from its own metadata file while startup reconciliation of the session index is still pending for it, so a session whose index row was not flushed before a crash no longer reports a stale directory right after a restart.
