---
"@moonshot-ai/kap-server": patch
---

Keep session creation, WebSocket subscriptions, and queue reads independent of MCP startup, apply first-prompt model changes before freezing the initial tool set, and let prompt aborts stop in-flight submissions before admission while still cancelling admitted prompts that are waiting on a slow UserPromptSubmit hook.
