---
"@moonshot-ai/kimi-code": patch
---

Avoid startup and session failures when another process briefly holds `~/.kimi-code/.projects-write-lock`, and surface diagnosable `storage.locked` error details when lock acquisition times out.
