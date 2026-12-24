---
"@moonshot-ai/agent-core-v2": patch
---

Create sessions with fewer file opens: the session lock is confirmed from its file attributes instead of re-reading it on every check, and a session writes one index marker at a time instead of one per change.
