---
"@moonshot-ai/agent-core-v2": patch
---

Stop the session index mirror from scheduling more flushes once it is disposed. A summary still queued at shutdown used to keep the mirror reading the closed query store every 100 ms for as long as the process lived.
