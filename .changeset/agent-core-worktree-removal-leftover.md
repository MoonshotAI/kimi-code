---
"@moonshot-ai/agent-core-v2": patch
---

Removing a worktree finishes the job when `git worktree remove` deleted the checkout's files and `.git` file but could not delete the directory itself, as happens on Windows while another process still uses the directory: the leftover directory is deleted with bounded retries and git's registration is cleared. The same applies to a managed worktree that an earlier removal left in that state. An external worktree whose `.git` file was already missing before the removal is still refused.
