---
'@moonshot-ai/kap-server': patch
---

Removing a half-created worktree, a session-export temporary directory, or a feedback scratch directory now retries the whole tree for at most about 5 seconds when a file in it is busy or protected, then logs a warning naming the path. Before, Node's per-level `maxRetries` multiplied the wait by four for every directory level above the held file, so cancelling a worktree setup, deleting its session, or starting the server after an interrupted setup could block for minutes to days, and the worktree failure was swallowed without a log.
