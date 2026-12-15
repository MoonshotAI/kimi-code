---
'@moonshot-ai/kimi-code-account': patch
'@moonshot-ai/kimi-telemetry': patch
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kimi-code-sdk': patch
'@moonshot-ai/kap-server': patch
---

Cache the active managed business workspace ID alongside stored OAuth credentials and attach it as `business_id` on telemetry events recorded while authenticated to a business workspace.
