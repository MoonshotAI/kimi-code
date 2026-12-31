---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Creating a session, reading one, restoring it from the archive and cancelling its current turn are now plain functions in the engine package that take and return protocol objects and report failures as protocol errors. The server routes call them, and the code that builds the session object sent to clients lives beside them. Requests, responses and error codes are unchanged.
