---
"@moonshot-ai/kimi-code": patch
---

Report an unknown session to editors in `kimi acp` with the `-32002` (resource not found) error code instead of `-32602`, and let deleting a session that no longer exists succeed.
