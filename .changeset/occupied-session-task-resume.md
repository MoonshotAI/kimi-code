---
"@moonshot-ai/agent-core-v2": patch
---

Allow resuming a session read-only while another process holds its lock even when background tasks have undelivered terminal notifications, and mark read-only sessions stale on subsequent write attempts so callers reload under the lock and reconcile pending task notifications before writing.
