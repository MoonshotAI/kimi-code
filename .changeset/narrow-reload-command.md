---
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
'@moonshot-ai/agent-core-v2': patch
---

Narrow `/reload` to reloading the session, `config.toml`, and workspace catalogs (`dirs`, `AGENTS.md` instructions, skills, and agent profiles): it no longer reloads `tui.toml` (run `/reload-tui` instead) and no longer reloads plugins or refreshes plugin session-start state (run `/plugins reload` to reload plugins).
