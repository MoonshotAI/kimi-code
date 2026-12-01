---
"kimi-code-app": minor
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Settings → Lab now takes every experimental switch from the running Kimi Code instance, adds a Beta group with an "enable all" switch, and lets you turn on session mentions and the tabbed session list from there; the prompt optimizer settings moved into the same tab. Experimental overrides in `config.toml` now live under `[experimental.cli]` and `[experimental.desktop]`; existing flat `[experimental]` keys keep working and are migrated on read. The SDK's experimental feature state reports `stage`, `effectTiming` and `active` instead of `surface` and `defaultEnabled`.
