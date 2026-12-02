---
"@moonshot-ai/kimi-code": minor
---

Rename the regular update channel to `latest` and add a managed `stable` channel that IT admins can enable with `update_channel = "stable"`; `KIMI_CODE_UPDATE_CHANNEL` now accepts `latest` instead of `stable`, and existing `stable` caches are not migrated.
