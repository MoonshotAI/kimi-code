---
"@moonshot-ai/kap-server": patch
"@moonshot-ai/agent-core-v2": patch
---

Release session locks again after the last journal and metadata writes when the server closes, so another server started in the same process can write to the session.
