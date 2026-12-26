---
"@moonshot-ai/agent-core-v2": patch
---

Projects: a sub-session that works in its own worktree is no longer blamed for files in the main folder that the user, a merge or another sub-session changed while it worked. Its report names only files that changed through its own tool calls and commands.
