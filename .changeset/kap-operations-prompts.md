---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Listing, submitting, steering, aborting and reordering a session's prompts are now plain functions in the engine package that take and return protocol objects and report failures as protocol errors. The server routes call them, and the table that turns engine errors into protocol error codes lives beside them. Requests, responses and error codes are unchanged.
