---
"@moonshot-ai/kap-server": patch
---

Serve session lists from an existing session index immediately at startup without waiting for projection or database write locks held by other processes, and log a warning when the session index is not ready within the startup budget.
