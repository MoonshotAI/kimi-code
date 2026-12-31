---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Listing sessions, archiving and restoring them one by one or in a batch, importing, forking, compacting, undoing, waiting, continuing, reloading, taking over, deleting, exporting, rating, renaming and the side-question agent are now plain functions in the engine package that take and return protocol objects. The server routes call them. Requests, responses and error codes are unchanged.
