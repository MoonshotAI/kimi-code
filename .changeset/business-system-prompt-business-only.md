---
"@moonshot-ai/agent-core-v2": patch
---

Fetch the `business_system_prompt` client config only while the active Kimi Code workspace is a business workspace. Tracked client configs can now require a business workspace, which checks the locally cached workspace identity (resolving it once through `/workspaces` on a cache miss, shared with telemetry) before requesting `/client_configs`, so personal workspaces no longer request `business_system_prompt` at startup or when creating sessions.
