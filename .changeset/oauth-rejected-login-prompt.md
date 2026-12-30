---
'@moonshot-ai/kimi-code-account': patch
'@moonshot-ai/agent-core-v2': patch
'kimi-code-app': patch
---

Tell the desktop app when the stored Kimi login is rejected: the account status reads as revoked, the app prompts once to sign in again, stops sends to Kimi models until then, and the failed turn offers "Sign in again" instead of "Continue".
