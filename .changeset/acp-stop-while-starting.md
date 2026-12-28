---
"@moonshot-ai/kimi-code": patch
---

Fix `kimi acp` waiting for the `UserPromptSubmit` hook to finish when a prompt is cancelled while the session is still starting. Cancelling a skill command at that point now ends as cancelled instead of an internal error.
