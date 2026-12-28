---
"kimi-code-app": patch
---

Add a Test connection action to the MCP add and edit dialog, with per-server status icons, a height-capped result banner that truncates long errors with an ellipsis, and a copyable error detail summary. Connection tests wait for the server's configured `startupTimeoutMs` instead of cutting slow-starting servers off early.
