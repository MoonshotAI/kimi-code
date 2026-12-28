---
"@moonshot-ai/acp-server": patch
---

Answer requests for unknown sessions with `-32002` and `data.sessionId`, and treat deleting an unknown session as a success.
