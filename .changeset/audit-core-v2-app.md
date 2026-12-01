---
"@moonshot-ai/kimi-code": patch
---

Git and workflow subprocesses no longer leak their handles, a worktree command whose output pipe never closes returns after one second instead of waiting out the git timeout, and a failed worktree cleanup is now reported instead of leaving state behind silently.
