---
"@moonshot-ai/agent-core-v2": patch
---

Allow resuming a session read-only while another process holds its lock even when background tasks have undelivered terminal notifications. Those notifications are deferred until the session acquires the lock and submits or continues a turn, then delivered once with that turn instead of rejecting the resume.
