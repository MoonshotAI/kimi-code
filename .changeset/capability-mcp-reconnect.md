---
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
'@moonshot-ai/agent-core-v2': patch
---

Reconnect previously failed plugin MCP servers automatically when their backing capability (such as KimiCU) finishes installing, drop the remaining /reload and /new hints after capability installs, and document when config.toml changes take effect.
