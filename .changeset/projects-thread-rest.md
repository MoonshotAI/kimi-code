---
"@moonshot-ai/agent-core-v2": patch
---

A project sub-session goes back to the state it had (idle, done, failed, stopped, interrupted or waiting for a usage limit) when the message that woke it is withdrawn before its turn began, also during a compaction, and when a question of one of its helpers is answered or gone after a restart. A skill that waits for a sub-session, and a message whose turn was just about to start, stay in its queue when the sub-session is stopped. The coordinator hears of a failed turn also while a helper of the sub-session waits for an answer, and the stored sub-session counts agree with the opened project.
