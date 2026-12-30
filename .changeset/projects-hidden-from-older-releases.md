---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Store the chats of a Tower Project, and folders that only hold such chats, with a visibility that releases without Tower Projects do not list on the desktop or in the CLI. The server marks the chats of earlier versions in the background after it starts. This version lists them as before, sends the same visibility to its clients, and finds the project of a chat again when an older release has rewritten its index row.
