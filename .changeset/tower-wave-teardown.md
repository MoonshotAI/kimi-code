---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Automatically remove clean closed worktrees and unreferenced `.tower/worktrees/` leftovers once every mission in the wave is merged or abandoned (without `force` or touching open-mission worktrees), while keeping manual `tower.teardown()` for partial cleanup.
