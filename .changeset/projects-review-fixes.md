---
"@moonshot-ai/agent-core-v2": patch
---

Never follow a link out of a project folder when a project file is written or deleted. Refuse shell commands and MCP calls of project threads that would change the project's settings, roles or reference files, and recognise wildcards, variables, substitutions and changes of folder in commands that reach a closed folder. Refuse searches below a folder that contains a closed one.
