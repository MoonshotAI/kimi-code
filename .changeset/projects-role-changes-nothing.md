---
"@moonshot-ai/agent-core-v2": minor
---

Close the ways a project sub-session whose role may neither edit files nor run commands could still change files: tools of MCP servers that are not marked read-only (the built-in browser stays available) and helper agents of the sub-session. Refusals name the role, and a change of the role applies from the next turn. Keep every agent out of the folder with approved project scripts, and keep sub-sessions that own a worktree from editing the project's main folder.
