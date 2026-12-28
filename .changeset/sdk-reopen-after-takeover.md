---
"@moonshot-ai/kimi-code-sdk": patch
---

Reopen a session after a takeover request closes its read-only copy, so later calls no longer fail with `session.not_found`.
