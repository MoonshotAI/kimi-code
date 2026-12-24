---
"@moonshot-ai/agent-core-v2": minor
---

Close the ways a read-only project thread could still change files: shell commands that are not known to be read-only, tools of MCP servers that are not marked read-only (the built-in browser stays available), and helper agents of the thread. Changing the setting applies to the next tool call. Keep every agent out of the folder with approved project scripts, and keep threads that own a worktree from editing the project's main folder.
