---
"@moonshot-ai/acp-server": patch
---

Include `messageId` on live and replayed `user_message_chunk`, `agent_message_chunk`, and `agent_thought_chunk` updates, and forward `additionalDirectories` on `session/load` and `session/resume` to session restoration.
