---
"@moonshot-ai/kap-server": patch
---

Compute `session_access` once per session read, and keep the session lock while the reload action reads the session again.
