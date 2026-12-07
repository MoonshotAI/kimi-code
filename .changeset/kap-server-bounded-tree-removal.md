---
'@moonshot-ai/kap-server': patch
---

Removing a half-created worktree now retries the whole directory for at most about 5 seconds when a file in it is busy or protected, then logs a warning naming the path and goes on to unregister the worktree and delete its branch. Before, Node's per-level `maxRetries` multiplied the wait by four for every directory level above the held file, so cancelling a worktree setup, deleting its session, or starting the server after an interrupted setup could block for minutes to days, and the failure was swallowed without a log.
