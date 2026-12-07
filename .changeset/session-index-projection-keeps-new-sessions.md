---
"@moonshot-ai/agent-core-v2": patch
---

A session index rebuild no longer removes sessions that were created while it ran. Before removing a stored session that its scan did not see, the rebuild now checks the session's state file, and removes the session only when the file is gone or unreadable. Before this fix, such a session was missing from session lists and counts until it was next updated, or until the next periodic reconciliation up to a minute later.
