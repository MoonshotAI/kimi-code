---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Workspaces (register, rename, re-root, trust, remove, list branches), git worktrees (list, inspect, look up, remove, and the retry, cancel, use-local and recreate actions of a session's worktree), a session's context outline and a turn's file changes are now plain functions in the engine package that take and return protocol objects. The session worktree service moved into the engine with them, so session and prompt operations call it directly. The server routes call these functions. Requests, responses and error codes are unchanged.
