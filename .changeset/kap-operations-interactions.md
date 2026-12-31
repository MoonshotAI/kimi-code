---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Listing a session's pending approvals and questions, and answering one, are now plain functions in the engine package that take and return protocol objects and report failures as protocol errors. The server routes call them; requests and responses are unchanged.
