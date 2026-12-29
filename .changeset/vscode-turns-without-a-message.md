---
"kimi-code": patch
---

Fix the chat panel looking idle while Kimi still works on an inserted message or on the result of a background task: the next message now waits in the queue, instead of missing from the conversation or stopping the running work with "Connection timed out."
