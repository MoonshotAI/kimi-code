---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Tower worktree cleanup: wave-close auto-cleanup (`tower.merge` / abandon closing all missions, clean closed and `.tower/worktrees/` orphan worktrees, non-force removal, dirty/symlink guards), bounded parallel `tower.teardown()` with abort support, and `tower.teardown()` partial cleanup.
