---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Tower wave-close worktree auto-cleanup (`tower.merge` / abandon closing all missions, clean closed and `.tower/worktrees/` orphan worktrees, non-force removal, dirty/symlink guards) and manual `tower.teardown()` partial cleanup.
