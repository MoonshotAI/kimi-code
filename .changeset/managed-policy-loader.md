---
"@moonshot-ai/agent-core-v2": minor
---

Add an OS-managed policy loader that reads administrator-owned `config.toml`, `config.d/*.toml`, `policy.toml`, `AGENTS.md`, and `rules/*.md` from the fixed platform managed root with symlink and write-permission trust checks, and applies managed configuration above user config, environment overlays, and runtime memory settings.
