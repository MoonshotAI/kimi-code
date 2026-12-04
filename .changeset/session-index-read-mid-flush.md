---
"@moonshot-ai/agent-core-v2": patch
---

Counting sessions, and listing the sessions before or after a given session, no longer miss a session whose queued update is written to the session index while the read is running. The count used to come out one short, and the page past that session used to come back empty.
