---
"@moonshot-ai/kap-server": patch
---

Raise the request body limit of prompt submission, steer, and skill activation endpoints from 1 MiB to 8 MiB, and answer oversized request bodies with error code `41307` and `details.limit_bytes` instead of resetting the connection.
