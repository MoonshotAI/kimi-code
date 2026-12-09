---
"@moonshot-ai/agent-core-v2": patch
---

Clear the worktree registration when rolling back a failed or cancelled worktree creation. `git worktree remove` refuses a worktree whose link file is missing or points to an admin directory git never finished, and `git worktree prune` skips the entry git leaves locked when it dies during setup, so the rollback now repeats the removal after deleting the directory and keeps the prune only as a last resort.
