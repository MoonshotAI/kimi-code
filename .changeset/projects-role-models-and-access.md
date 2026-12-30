---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
---

A project role can list several models with a range of thinking levels, and say which tools and MCP servers its sub-sessions may use. A sub-session takes the first model it can use and goes on with the next one, in the same turn, when a model is out of quota, not available or does not answer. What a role allows also holds for the helper agents of its sub-sessions. A sub-session has the permission modes of the project chat and follows it until the user chooses another mode for the sub-session. `GET /projects/{project_id}/tools` lists the MCP servers and tools to choose from; project summaries tell the last activity, the last finished turns and whether the folder is gone; outputs name the sub-session that made them. New worktree branches are called `agent/…`; existing `kimi/…` branches keep working.
