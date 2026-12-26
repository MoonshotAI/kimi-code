---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

After a restart, compare the whole message and its attachments and skills when a `prompt_id` is used again: the same request is still recognised and does not run twice, also once a compaction has shortened the message, and any other request is refused with 40927 instead of being dropped. `POST /sessions/{id}/skills/{name}:activate` recognises a skill that still waits in a queue, and refuses a used `prompt_id` for another skill, other arguments or other attachments.
