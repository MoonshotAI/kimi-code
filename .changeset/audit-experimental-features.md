---
"kimi-code-app": minor
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Settings → Lab now takes every experimental switch from the running Kimi Code instance, adds a Beta group with an "enable all" switch, and lists every remaining flag the instance exposes so none is unreachable; the prompt optimizer settings moved into the same tab. Turning the Beta switch on asks for confirmation, and while it is on each Beta feature can still be turned off individually: that detaches the feature by turning the master off and keeping the other enabled Beta features explicitly on. Experimental overrides in `config.toml` now live under `[experimental.cli]` and `[experimental.desktop]`: an existing flat `[experimental]` key in the file keeps working and is migrated into both buckets on read, but `POST /api/v1/config` now rejects a flat `experimental` patch — send `{ "experimental": { "cli": { "<flag>": true } } }`. The SDK's experimental feature state reports `stage`, `effectTiming` and `active` instead of `surface` and `defaultEnabled`.
