---
'@moonshot-ai/agent-core-v2': patch
---

Store uploaded file metadata in a first-line JSON header of each uploaded blob instead of a shared index file so processes sharing a home directory do not overwrite each other's uploads.
