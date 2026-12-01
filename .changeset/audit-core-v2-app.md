---
"@moonshot-ai/kimi-code": patch
---

Git and workflow subprocesses no longer leak their handles, and a git command whose output pipe never closes now gives up after one second instead of hanging. A failed worktree cleanup is reported instead of leaving state behind silently. A session search no longer runs past its own time limit when the session index is still rebuilding, cancelling a web search no longer re-sends the request, and a plugin download that stalls now times out even when the install can be cancelled.
