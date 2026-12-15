---
'@moonshot-ai/kimi-telemetry': patch
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Use the access token's workspace-scoped `user_id` claim as the telemetry payload `user_id` for events recorded while authenticated, falling back to the device-derived ID when logged out; buffered events keep the user ID they were recorded under and are sent in one request per user ID.
