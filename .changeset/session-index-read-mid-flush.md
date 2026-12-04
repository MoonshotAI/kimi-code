---
"@moonshot-ai/agent-core-v2": patch
---

Counting sessions, and listing the sessions before or after a given session, no longer go wrong when a queued session update is written to the session index while the read is running. The count could be off by one, and the page past a session that had just been created could come back empty.
