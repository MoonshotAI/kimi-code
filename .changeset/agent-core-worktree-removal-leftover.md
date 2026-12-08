---
"@moonshot-ai/agent-core-v2": patch
---

Removing a worktree now finishes when git deleted the checkout's contents but could not delete the folder itself, as happens on Windows while another process uses the folder as its working directory: the leftover folder is deleted with bounded retries (about 8 seconds), any remaining git registration is cleared, and the requested branch deletion still runs. Folders git refused to touch, such as locked worktrees, are left as they were.
