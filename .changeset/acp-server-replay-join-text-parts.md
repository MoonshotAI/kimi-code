---
'@moonshot-ai/acp-server': patch
---

Replay each persisted user message as a single user_message_chunk with its text parts joined on separate lines instead of emitting one chunk per part, which made ACP clients render multi-part prompts glued onto one line.
