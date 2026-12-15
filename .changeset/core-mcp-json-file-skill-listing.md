---
'@moonshot-ai/agent-core-v2': patch
---

Expose a path-based MCP JSON file accessor that serializes read-modify-write cycles and emits a write event, now used by the global MCP config store, and expose the project skill listing (discovery roots, contributions and the disable policy) that the workspace skill route previously assembled itself.
