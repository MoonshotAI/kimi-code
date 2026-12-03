---
"kimi-code-app": patch
---

Render dialog error and success banners with the Banner variants they name: five call sites passed `tone`, which `Banner` does not declare, so every error and success banner rendered with the default info styling.
