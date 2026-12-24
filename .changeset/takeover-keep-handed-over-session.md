---
"@moonshot-ai/agent-core-v2": patch
---

Keep the session lock while a client closes its outdated copy of a session and reads it again, so no other client can take the session in between.
