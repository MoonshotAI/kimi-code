---
"@moonshot-ai/agent-core-v2": patch
---

Never follow a link out of a project folder when a project file is written or deleted. Refuse shell commands and MCP calls of project sub-sessions that would change the project's settings, roles or reference files, and recognise wildcards, variables, substitutions and changes of folder in commands that reach a closed folder. Refuse searches below a folder that contains a closed one. Deleting a project first stops its sub-sessions; agents of a deleted project may not use tools, and its chat becomes an ordinary session with the default permission mode and tools. Check the limits of a sub-session again right before a waiting tool call runs. Believe an MCP server's claim that a tool is read-only only when the user, a trusted project or an administrator configured that server. A half-made worktree is undone at start-up even when its record changed while it was being recovered, instead of staying "preparing" next to the new one.
