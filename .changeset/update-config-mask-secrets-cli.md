---
"@moonshot-ai/kimi-code": minor
---

Mask secret values in `/update-config` by replacing direct raw-config editing with `kimi config draft` masked candidates and local `kimi config apply` restoration, and add those CLI commands. Run `/update-config` for the guided flow, or `kimi config draft --print` to view masked config without writing files.
