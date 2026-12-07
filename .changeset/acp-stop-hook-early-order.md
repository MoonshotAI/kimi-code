---
"@moonshot-ai/acp-server": patch
---

Keep an agent-started continuation (such as a blocking `Stop` hook follow-up) queued behind early chunks of a prompt whose launch acknowledgement is still in flight, so `session/update` chunks reach ACP editors in the order the turns produced them.
