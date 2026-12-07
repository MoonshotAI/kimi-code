---
"@moonshot-ai/agent-core-v2": patch
---

Prune the worktree registration when rolling back a failed worktree creation: `git worktree remove` refuses a worktree whose link file was never written, so the entry used to survive the rollback that deleted its directory.
