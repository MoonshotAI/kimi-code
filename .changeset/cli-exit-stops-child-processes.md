---
"@moonshot-ai/kimi-code": patch
---

Fix MCP servers and background commands being left running when the CLI, `kimi web` or `kimi acp` exits on a closed terminal, a second Ctrl+C, a crash or a termination signal.
