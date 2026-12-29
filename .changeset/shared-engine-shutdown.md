---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/acp-server": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Add one engine shutdown sequence and use it from the server, the ACP server and the SDK. The SDK now also waits for pending session metadata writes and releases held session locks on close, and the ACP server waits for MCP OAuth flows to stop before the engine is disposed.
