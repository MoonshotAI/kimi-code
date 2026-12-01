---
"@moonshot-ai/kimi-code": minor
"kimi-code-app": minor
---

Add organization-managed policy support for enforcing configuration, system-prompt instructions, hooks, MCP servers, read-only managed plugins, and model, permission, tool, and plugin restrictions. Administrators can place `config.toml`, `config.d/*.toml`, `policy.toml`, `AGENTS.md`, `rules/*.md`, `mcp.json`, or `plugins/<dir>/` in `/Library/Application Support/Kimi/Code` (macOS), `/etc/kimi/code` (Linux), or `%ProgramData%\Kimi\Code` (Windows) to apply them to every session, including resumed sessions.
