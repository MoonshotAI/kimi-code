---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Use cloud-tuned main agent instructions for signed-in Kimi Code models when available, falling back to the bundled ones. Set `cloud_instructions = false` in `config.toml` to always use the bundled instructions.
