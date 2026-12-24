---
"@moonshot-ai/agent-core-v2": patch
---

Document the three-tier background and local Node.js execution model in the built-in extension authoring skill and add an architectural anchor to the sparse Plugin Dev mode reminder: eager background sandbox boot for runtime registration scopes, host-managed `stdio` MCP child processes bridged from the Web sandbox over MCP tool RPC, per-event top-level local hook commands versus three-second sandbox hook callbacks, `local-process` trust boundaries, and an explicit ban on instructing users to self-host loopback HTTP servers.
