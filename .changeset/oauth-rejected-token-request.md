---
"@moonshot-ai/kimi-code-account": patch
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"@moonshot-ai/kap-server": patch
---

Fail a model request at once with an authentication error when the stored Kimi login was rejected or is missing, instead of retrying it with backoff, and log the reason for every retried request. Browse the default plugin marketplace anonymously when the stored login was rejected, as when signed out.
