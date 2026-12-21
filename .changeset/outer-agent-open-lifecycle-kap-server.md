---
"@moonshot-ai/kap-server": patch
---

Keep session creation, WebSocket subscriptions, and queue reads independent of MCP startup, apply first-prompt model changes before freezing the initial tool set, and let prompt aborts cancel in-flight submissions without waiting for agent opening.
