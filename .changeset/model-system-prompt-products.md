---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Use per-model main agent instructions tuned in the cloud for signed-in Kimi Code models, falling back to the bundled instructions when none apply. Set `cloud_instructions = false` in `config.toml` to always use the bundled instructions.
