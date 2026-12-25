---
"@moonshot-ai/agent-core-v2": patch
---

Treat a session lock as still held while its file cannot be read, and reclaim a lock file that the same service could not remove when it released the session.
