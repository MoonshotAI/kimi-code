---
'@moonshot-ai/agent-core-v2': patch
---

Store uploaded file metadata in content-hashed blob keys instead of a shared index file so processes sharing a home directory do not overwrite each other's uploads. Reject uploads whose encoded metadata key exceeds 225 bytes rather than truncating the file name.
