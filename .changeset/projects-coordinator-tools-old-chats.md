---
"@moonshot-ai/agent-core-v2": patch
---

The coordinator of a project chat created by an earlier version gets all the tools the coordinator has in the running version, such as ThreadCompact, RoleWrite and RoleDelete, as callable tools in its next turn. Tools turned off by the user or by managed policy stay off, and opening the chat again no longer adds and removes tools each time.
