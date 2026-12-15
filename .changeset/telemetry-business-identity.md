---
'@moonshot-ai/kimi-code-account': patch
'@moonshot-ai/kimi-telemetry': patch
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kimi-code-sdk': patch
'@moonshot-ai/kap-server': patch
---

Attach the active managed business workspace ID as the `business_id` envelope context field on telemetry events recorded while authenticated to a business workspace. The workspace is resolved from the access token's workspace-scoped `user_id` claim through a local cache of business IDs keyed by that user ID, filled when switching workspaces or by a single workspace lookup on a cache miss; stored OAuth credentials are unchanged.
